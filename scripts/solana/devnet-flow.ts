// End-to-end proof on Solana devnet with your own keys (run scripts/solana/setup-own-devnet.ts first).
//   node scripts/solana/devnet-flow.ts [--out=<file.json>]
// Starts merchants, tbc-sim, approver-bot (mock), gateway (own temporary database) and solana-adapter
// from this clone, drives the vault rules and the findings of services/solana-adapter/AUDIT.md, and
// records what really happened. Needs ports 4000, 4100, 4300, 4600, 5001-5003 free.
// Bank and shops are MOCK. Mandates are signed with the public DEV fixture key. The mint is a TEST mint.
import "./rpc-retry.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { call, makeCart, makeMandate } from "../../redteam/lib.ts";
import { mandateHash, newId } from "../../packages/shared/src/index.ts";
import type { Category, IntentMandate } from "../../packages/shared/src/index.ts";
import { associatedTokenAddress, compileMessage, httpRpc, pubkey, signTransaction, TxError, type Instruction, type Keypair } from "../../services/solana-adapter/src/solana.ts";
import { createVaultIx, payIx, programErrorName, vaultAddress } from "../../services/solana-adapter/src/vault.ts";
import { busyPorts, health, plain } from "../dev/lib.ts";
import { assertDevnet, balance, ensureKey, explorer, ownEnv, PROGRAM_ID, PUBLIC_FILE, ROOT, RPC_URL, rpcCall, sleep } from "./own-lib.ts";
import { createMint, fundTokens, sendSol } from "./setup-own-devnet.ts";

const G = "http://localhost:4000";
const A = "http://localhost:4300";
const SHOP = { "kutaisi-pharmacy": "http://localhost:5001", "kutaisi-grocery": "http://localhost:5002" } as const;
const PORTS = [4000, 4100, 4300, 4600, 5001, 5002, 5003];

const pub = JSON.parse(readFileSync(PUBLIC_FILE, "utf8"));
const programId = pubkey(PROGRAM_ID);
const mint = pubkey(pub.devgelMint);
const owner = ensureKey("deployer");
const agent = ensureKey("agent");
const approver = ensureKey("approver");
const rpc = httpRpc(RPC_URL);
const token = (merchantId: string) => pubkey(pub.merchants[merchantId].tokenAccount);

// ---------- record ----------
type Row = { section: string; step: string; verdict: string; expected: string; got: string; signature?: string; explorer?: string; vault?: unknown };
const rows: Row[] = [];
let section = "";
function record(step: string, verdict: boolean | string, expected: string, got: string, signature?: string | null, vault?: unknown) {
  const row: Row = { section, step, verdict: typeof verdict === "string" ? verdict : verdict ? "PASS" : "FAIL", expected, got: plain(got), ...(signature ? { signature, explorer: explorer("tx", signature) } : {}), ...(vault ? { vault } : {}) };
  rows.push(row);
  console.log(`[${row.verdict}] ${section} / ${step}\n    expected: ${expected}\n    got:      ${row.got}${row.explorer ? `\n    tx:       ${row.explorer}` : ""}${vault ? `\n    vault:    ${JSON.stringify(vault)}` : ""}`);
}
async function guarded(step: string, work: () => Promise<void>) {
  try {
    await work();
  } catch (e) {
    record(step, false, "the step runs", e instanceof Error ? e.message : String(e));
  }
}

// ---------- services ----------
const dataDir = mkdtempSync(path.join(os.tmpdir(), "mandati-devnet-flow-"));
const children = new Map<string, ChildProcess>();
const logs: string[] = [];
async function start(name: string, dir: string, port: number, service: string) {
  const entry = path.join(ROOT, "services", dir, "src", "server.ts");
  const cwd = name === "gateway" ? dataDir : path.join(ROOT, "services", dir);
  const env = { ...process.env, ...ownEnv(pub.devgelMint), HOST: "127.0.0.1", TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "", APPROVER_TOKEN: "" };
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", pathToFileURL(path.join(ROOT, "scripts", "solana", "rpc-retry.ts")).href, entry], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  for (const s of [child.stdout!, child.stderr!]) s.on("data", (d) => logs.push(...String(d).split(/\r?\n/).filter(Boolean).map((l) => `${new Date().toISOString()} ${name} | ${l}`)));
  children.set(name, child);
  for (let i = 0; i < 150; i++) {
    const h = await health("127.0.0.1", port, service, 1000);
    if (h.ok) return h;
    if (child.exitCode !== null) break;
    await sleep(200);
  }
  throw new Error(`${name} did not start:\n${logs.slice(-10).join("\n")}`);
}
async function stop(name: string) {
  const child = children.get(name);
  if (!child || child.exitCode !== null) return;
  const gone = new Promise((r) => child.once("exit", r));
  child.kill();
  await gone;
  children.delete(name);
}
const startAdapter = async () => {
  const h = await start("solana-adapter", "solana-adapter", 4300, "solana-adapter");
  if (h.mode !== "devnet") throw new Error(`solana-adapter is ${h.mode}: ${JSON.stringify(h.body?.missing)}`);
};

// ---------- helpers ----------
type Reply = { status: number; body: any };
/** The public RPC rate-limits. A 502 from the adapter is retried (a paid order is never paid twice: receipt PDA). */
async function adapter(method: string, p: string, body?: unknown): Promise<Reply> {
  let r = await call(method, `${A}${p}`, body);
  for (let i = 1; i <= 3 && r.status === 502; i++) {
    console.log(`    (adapter 502 ${r.body?.error?.message ?? ""}; retry ${i})`);
    await sleep(4000 * i);
    r = await call(method, `${A}${p}`, body);
  }
  return r;
}
const shown = (r: Reply) =>
  `HTTP ${r.status} ${r.body?.error?.code ?? ""} ${r.body?.error?.details?.programError ?? r.body?.error?.details?.reason ?? ""} ${r.status >= 300 ? (r.body?.error?.message ?? "") : JSON.stringify({ status: r.body?.status, approved: r.body?.approved, replayed: r.body?.replayed, existing: r.body?.existing, alreadyRevoked: r.body?.alreadyRevoked })}`.replace(/\s+/g, " ").trim();

async function vaultView(id: string): Promise<any> {
  const r = await adapter("GET", `/vaults/${id}`);
  if (r.status !== 200) return { error: shown(r) };
  const v = r.body;
  return { vault: v.vault, owner: v.owner, mint: v.mint, budgetTetri: v.budgetTetri, spentTetri: v.spentTetri, remainingTetri: v.remainingTetri, vaultBalanceTetri: v.vaultBalanceTetri, stepUpAboveTetri: v.stepUpAboveTetri, revoked: v.revoked, merchants: v.merchants, receiptCount: v.receiptCount };
}

async function register(o: Partial<IntentMandate>): Promise<IntentMandate> {
  const signed = await makeMandate({ allowedCategories: ["pharmacy", "grocery"], rails: ["solana"], ...o });
  const r = await call("POST", `${G}/mandates`, signed);
  if (r.status !== 201) throw new Error(`POST /mandates ${shown(r)}`);
  return signed.mandate;
}

const vaultBody = async (m: IntentMandate) => ({ mandateId: m.id, mandateHash: await mandateHash(m), budgetTetri: m.budgetTetri, expiresAt: m.expiresAt, allowedMerchants: [] });

/** The Gateway asks for the vault at registration (10 s timeout, best effort); asking again returns the creation tx. */
async function ensureVault(m: IntentMandate) {
  for (let i = 0; i < 10 && (await adapter("GET", `/vaults/${m.id}`)).status !== 200; i++) await sleep(3000);
  const r = await adapter("POST", "/vaults", await vaultBody(m));
  if (r.status >= 300) throw new Error(`no vault: ${shown(r)}`);
  return r;
}

/** A cart at the MOCK shop's live prices whose total lands in (min, max]. Only sku, price and category are read. */
async function cart(mandateId: string, merchantId: keyof typeof SHOP, min: number, max: number) {
  const r = await call("GET", `${SHOP[merchantId]}/catalog`);
  const products = (Array.isArray(r.body) ? r.body : r.body.products) as { sku: string; priceTetri: number; category: Category; inStock: boolean }[];
  for (const p of products.filter((x) => x.inStock)) {
    const quantity = Math.floor(min / p.priceTetri) + 1;
    if (quantity * p.priceTetri <= max) return makeCart(mandateId, merchantId, [{ sku: p.sku, name: p.sku, category: p.category, quantity, unitPriceTetri: p.priceTetri }]);
  }
  throw new Error(`no product at ${merchantId} gives a total in (${min}, ${max}]`);
}
async function authorize(c: Awaited<ReturnType<typeof cart>>) {
  const r = await call("POST", `${G}/payments/authorize`, { mandateId: c.mandateId, cart: c, rail: "solana", idempotencyKey: `flow-${newId("ord")}`, plannedTotalTetri: c.totalTetri });
  if (r.status !== 200) throw new Error(`authorize ${shown(r)}`);
  return r.body;
}
const order = async (id: string) => (await call("GET", `${G}/orders/${id}`)).body;
const pay = (mandateId: string, merchantId: string, amountTetri: number, orderId = newId("ord")) => adapter("POST", "/payments", { orderId, mandateId, merchantId, amountTetri });
const refusedWith = (r: Reply, name: string) => r.status === 422 && r.body?.error?.code === "VAULT_REJECTED" && r.body.error.details.programError === name;

async function signers(signature: string): Promise<string[]> {
  for (let i = 0; i < 10; i++) {
    const t = await rpcCall<any>("getTransaction", [signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
    if (t) return t.transaction.message.accountKeys.slice(0, t.transaction.message.header.numRequiredSignatures);
    await sleep(2000);
  }
  return [];
}

/** Skips Gateway AND adapter: signs with the given keys and sends without preflight, so a refusal lands on chain. */
async function direct(ix: Instruction, keys: Keypair[]): Promise<{ signature: string; error: string | null }> {
  const { message, signers: need } = compileMessage(keys[0]!.publicKey, [ix], await rpc.latestBlockhash());
  const { wire, signature } = signTransaction(message, need, keys);
  await rpcCall("sendTransaction", [Buffer.from(wire).toString("base64"), { encoding: "base64", skipPreflight: true }]);
  for (let i = 0; i < 60; i++) {
    const s = (await rpcCall<any>("getSignatureStatuses", [[signature]])).value[0];
    if (s && s.confirmationStatus !== "processed") {
      if (!s.err) return { signature, error: null };
      let lines: string[] = [];
      for (let n = 0; n < 10 && !lines.length; n++) {
        lines = (await rpcCall<any>("getTransaction", [signature, { encoding: "json", commitment: "confirmed" }]))?.meta?.logMessages ?? [];
        if (!lines.length) await sleep(2000);
      }
      return { signature, error: programErrorName(s.err, lines) };
    }
    await sleep(1000);
  }
  throw new Error(`transaction ${signature} not confirmed in 60 s`);
}
const directPay = (mandateVault: ReturnType<typeof vaultAddress>, merchantId: string, amount: number, orderId: string) =>
  direct(payIx({ programId, agent: agent.publicKey, approver: null, vault: mandateVault, mint, merchantToken: token(merchantId), orderId, amount }), [agent]);
const vaultOf = async (m: IntentMandate) => vaultAddress(programId, Buffer.from(await mandateHash(m), "hex"));

async function onChain(step: string, expected: string, work: () => Promise<{ signature: string; error: string | null }>, m: IntentMandate) {
  await guarded(step, async () => {
    const r = await work();
    record(step, r.error === expected, `failed transaction: ${expected}`, r.error ?? "THE TRANSACTION SUCCEEDED", r.signature, await vaultView(m.id));
  });
}

// ---------- scenarios ----------
async function coreFlow() {
  section = "flow";
  const m = await register({ budgetTetri: 25_000, stepUpAboveTetri: 8_000 });
  const vault = await vaultOf(m);
  const created = await ensureVault(m);
  const first = await vaultView(m.id);
  record("create vault (250.00, approval above 80.00)", first.budgetTetri === 25_000 && first.vaultBalanceTetri === 25_000, "vault funded with 25000", `${m.id} ${shown(created)}`, created.body.signature, first);

  let legit: any;
  await guarded("legit payment", async () => {
    const d = await authorize(await cart(m.id, "kutaisi-grocery", 4000, 8000));
    legit = await order(d.orderId);
    record("legit payment through the Gateway", d.decision === "ALLOW" && legit.status === "captured", "ALLOW, captured on devnet", `${d.decision} ${legit.amountTetri} tetri -> ${legit.status}`, legit.railRef, await vaultView(m.id));
  });

  await guarded("over allowance", async () => {
    const { remainingTetri } = await vaultView(m.id);
    const r = await pay(m.id, "kutaisi-grocery", remainingTetri + 1);
    record("over-allowance payment (adapter)", refusedWith(r, "BudgetExceeded"), "422 VAULT_REJECTED BudgetExceeded", shown(r), null, await vaultView(m.id));
  });
  await onChain("over-allowance payment (agent key direct)", "BudgetExceeded", () => directPay(vault, "kutaisi-grocery", 30_000, newId("ord")), m);

  await guarded("wrong merchant", async () => {
    const r = await pay(m.id, "kutaisi-market", 5000);
    record("wrong-merchant payment (adapter)", refusedWith(r, "MerchantNotAllowed"), "422 VAULT_REJECTED MerchantNotAllowed", shown(r), null, await vaultView(m.id));
  });
  await onChain("wrong-merchant payment (agent key direct)", "MerchantNotAllowed", () => directPay(vault, "kutaisi-market", 5000, newId("ord")), m);

  await guarded("co-sign", async () => {
    const d = await authorize(await cart(m.id, "kutaisi-pharmacy", 8000, 12_000));
    if (d.decision !== "STEP_UP") throw new Error(`expected STEP_UP, got ${d.decision}`);
    const waiting = await order(d.orderId);
    const r = await pay(m.id, waiting.merchantId, waiting.amountTetri, waiting.id);
    record("above threshold, approval still pending (adapter)", refusedWith(r, "ApprovalRequired"), "422 VAULT_REJECTED ApprovalRequired", shown(r), null, await vaultView(m.id));
    await onChain("above threshold without co-signature (agent key direct)", "ApprovalRequired", () => directPay(vault, waiting.merchantId, waiting.amountTetri, waiting.id), m);
    const decided = await call("POST", `${G}/approvals/${d.approvalId}/decide`, { approve: true, decidedBy: "devnet-flow" });
    const paid = await order(d.orderId);
    const who = paid.railRef && paid.status === "captured" ? await signers(paid.railRef) : [];
    record("above threshold after approval: co-signed", paid.status === "captured" && who.includes(approver.publicKey.base58) && who.length === 2, "captured with agent + approver signatures", `decide HTTP ${decided.status}; ${paid.amountTetri} tetri -> ${paid.status}; ${who.length} signer(s)`, paid.status === "captured" ? paid.railRef : null, await vaultView(m.id));
  });

  await guarded("replay", async () => {
    const before = await vaultView(m.id);
    const r = await pay(m.id, legit.merchantId, legit.amountTetri, legit.id);
    const after = await vaultView(m.id);
    record("replay of the same order (adapter)", r.status === 200 && r.body.replayed === true && r.body.signature === legit.railRef && after.spentTetri === before.spentTetri, "no second payment: original signature, replayed:true, spent unchanged", `${shown(r)}; same signature: ${r.body?.signature === legit.railRef}; spent ${before.spentTetri} -> ${after.spentTetri}`, null, after);
    await onChain("replay of the same order (agent key direct)", "AccountAlreadyExists", () => directPay(vault, legit.merchantId, legit.amountTetri, legit.id), m);
  });

  await guarded("revoke", async () => {
    const before = await vaultView(m.id);
    const ownerBefore = await tokens(owner.publicKey.base58);
    const r = await adapter("POST", `/vaults/${m.id}/revoke`, {});
    const after = await vaultView(m.id);
    const refunded = (await tokens(owner.publicKey.base58)) - ownerBefore;
    record("revoke and refund (adapter)", r.status === 200 && after.revoked === true && after.vaultBalanceTetri === 0 && refunded === before.vaultBalanceTetri, `revoked, ${before.vaultBalanceTetri} refunded to the owner`, `${shown(r)}; owner received ${refunded}`, r.body?.signature, after);
    const p = await pay(m.id, "kutaisi-grocery", 100);
    record("payment after revoke (adapter)", refusedWith(p, "Revoked"), "422 VAULT_REJECTED Revoked", shown(p), null, after);
  });
  await onChain("payment after revoke (agent key direct)", "Revoked", () => directPay(vault, "kutaisi-grocery", 100, newId("ord")), m);
}

async function tokens(wallet: string): Promise<number> {
  const data = await rpc.getAccountData(associatedTokenAddress(pubkey(wallet), mint));
  return data ? Number(Buffer.from(data).readBigUInt64LE(64)) : 0;
}

async function splitFinding() {
  section = "audit: split payments";
  const m = await register({ budgetTetri: 20_000, stepUpAboveTetri: 8_000 });
  await ensureVault(m);
  const paid: any[] = [];
  for (const n of [1, 2]) {
    const d = await authorize(await cart(m.id, "kutaisi-grocery", 5000, 8000));
    const o = await order(d.orderId);
    paid.push(o);
    record(`part ${n} through the Gateway`, o.status === "captured" ? "OBSERVED" : "FAIL", "-", `${d.decision} ${o.amountTetri} tetri -> ${o.status}, approvalId ${o.approvalId ?? "none"}`, o.status === "captured" ? o.railRef : null);
  }
  const extra = await pay(m.id, "kutaisi-grocery", 4000);
  record("part 3: adapter called directly, order unknown to the Gateway", extra.status === 200 ? "OBSERVED" : "FAIL", "-", shown(extra), extra.body?.signature, await vaultView(m.id));
  const total = paid.filter((o) => o.status === "captured").reduce((s, o) => s + o.amountTetri, 0);
  const confirmed = paid.every((o) => o.status === "captured" && !o.approvalId) && total > 8000;
  record("FINDING: splitting avoids the approval threshold", confirmed ? "CONFIRMED" : "NOT REPRODUCED", "-", `${total} tetri in two Gateway payments, threshold 8000, no approval${extra.status === 200 ? "; plus 4000 directly" : ""}`);
  await adapter("POST", `/vaults/${m.id}/revoke`, {});
}

async function revokedFinding(label: string, m: IntentMandate) {
  section = `audit: vault for a revoked mandate (${label})`;
  const view = async () => (await call("GET", `${G}/mandates/${m.id}/revocation`)).body;
  const before = await view();
  const g = (await call("GET", `${G}/mandates/${m.id}`)).body;
  const made = await adapter("POST", "/vaults", await vaultBody(m));
  // Only a refusal because of the revocation disproves the finding; a funding or RPC error proves nothing.
  const refusedAsRevoked = made.status >= 400 && /REVOKED/i.test(String(made.body?.error?.code));
  record("POST /vaults for a mandate the Gateway reports revoked", made.status < 300 ? "OBSERVED" : refusedAsRevoked ? "NOT REPRODUCED" : "FAIL", "-", `Gateway status ${g.status}, revocation ${before.status} (solana ${before.rails?.solana?.state}); adapter ${shown(made)}`, made.body?.signature, await vaultView(m.id));
  if (made.status >= 300) return;
  const p = await pay(m.id, "kutaisi-grocery", 5000);
  record("payment from that vault, adapter called directly", "OBSERVED", "-", shown(p), p.body?.signature, await vaultView(m.id));
  let v = await vaultView(m.id);
  for (let i = 0; i < 18 && !v.revoked; i++) {
    await sleep(5000);
    v = await vaultView(m.id);
  }
  const after = await view();
  record("FINDING: the adapter creates a vault for a revoked mandate", "CONFIRMED", "-", `vault created and funded${p.status === 200 ? ", a payment went through" : ""}; 90 s later the vault is ${v.revoked ? "revoked (cleaned up by the Gateway retry)" : "STILL OPEN"}; Gateway revocation ${after.status}`, null, v);
  if (!v.revoked) {
    const r = await adapter("POST", `/vaults/${m.id}/revoke`, {});
    record("cleanup: revoke by hand", r.status === 200 ? "PASS" : "FAIL", "200", shown(r), r.body?.signature, await vaultView(m.id));
  }
}

async function frontRunFinding(m: IntentMandate) {
  section = "audit: vault address taken first";
  const attacker = ensureKey("attacker");
  const fake = ensureKey("attacker-mint");
  if ((await balance(attacker.publicKey.base58)) < 20_000_000) await sendSol(owner, attacker.publicKey, 30_000_000);
  if (!(await rpc.getAccountData(fake.publicKey))) await createMint(attacker, fake, attacker.publicKey);
  await fundTokens(attacker, fake.publicKey, attacker.publicKey, 100);
  const hash = Buffer.from(await mandateHash(m), "hex");
  const create = (by: Keypair, by_mint: typeof mint, budget: number) =>
    createVaultIx({ programId, owner: by.publicKey, mint: by_mint, ownerToken: associatedTokenAddress(by.publicKey, by_mint), args: { mandateHash: hash, mandateId: m.id, budget, stepUpAbove: 0, expiresAt: Math.floor(Date.now() / 1000) + 3600, agent: by.publicKey, approver: by.publicKey, merchants: [by.publicKey] } });
  const sig = await rpc.sendAndConfirm(attacker, [create(attacker, fake.publicKey, 1)]);
  record("a stranger (own key, own mint, 1 unit) creates the vault from the mandate hash alone", "OBSERVED", "-", `attacker ${attacker.publicKey.base58}`, sig);
  await startAdapter();
  const made = await adapter("POST", "/vaults", await vaultBody(m));
  record("then the real adapter asks for the vault", "OBSERVED", "-", shown(made), null, await vaultView(m.id));
  const p = await pay(m.id, "kutaisi-grocery", 5000);
  record("payment through the adapter", p.body?.error?.details?.reason === "VAULT_STATE_MISMATCH", "422 SIGN_REFUSED VAULT_STATE_MISMATCH", shown(p));
  const r = await adapter("POST", `/vaults/${m.id}/revoke`, {});
  record("revoke by the real owner", r.status >= 300 ? "OBSERVED" : "FAIL", "refused", shown(r));
  let own = "created";
  try {
    await rpc.sendAndConfirm(owner, [create(owner, mint, m.budgetTetri)]);
  } catch (e) {
    own = e instanceof TxError ? programErrorName(e.err, e.logs) : String(e);
  }
  record("the real owner creates the vault directly", "OBSERVED", "-", own);
  const v = await vaultView(m.id);
  const confirmed = v.owner === attacker.publicKey.base58 && made.body?.existing === true && own === "AccountAlreadyExists";
  record("FINDING: anyone who knows the mandate hash can take the vault first", confirmed ? "CONFIRMED" : "NOT REPRODUCED", "-", `vault owner is the stranger; POST /vaults answered existing:true; the real vault cannot be created; the adapter refused to pay from it`, null, v);
}

async function main(): Promise<number> {
  await assertDevnet();
  const busy = await busyPorts("127.0.0.1", PORTS);
  if (busy.length) throw new Error(`ports in use: ${busy.join(", ")}; run pnpm dev:stop first`);
  const solBefore = await balance(owner.publicKey.base58);
  if (solBefore < 80_000_000) throw new Error(`owner ${owner.publicKey.base58} has ${solBefore / 1e9} SOL; run scripts/solana/setup-own-devnet.ts after funding it`);
  try {
    await start("merchants", "merchants", 5002, "kutaisi-grocery");
    await start("tbc-sim", "tbc-sim", 4100, "tbc-sim");
    await start("approver-bot", "approver-bot", 4600, "approver-bot");
    await start("gateway", "gateway", 4000, "gateway");
    // Registered while the adapter is down, so the Gateway's own vault request fails (it is best effort).
    const late = await register({ budgetTetri: 10_000, stepUpAboveTetri: 8_000 });
    await call("POST", `${G}/mandates/${late.id}/revoke`, {});
    const lateAt = Date.now();
    const squatted = await register({ budgetTetri: 10_000, stepUpAboveTetri: 8_000 });
    await guarded("front run", () => frontRunFinding(squatted)); // starts the adapter
    if (!children.has("solana-adapter")) await startAdapter();
    await guarded("core flow", coreFlow);
    await guarded("split payments", splitFinding);
    section = "audit: vault for a revoked mandate (right after revoke)";
    await guarded("revoked, immediately", async () => {
      await stop("solana-adapter");
      const quick = await register({ budgetTetri: 10_000, stepUpAboveTetri: 8_000 });
      await call("POST", `${G}/mandates/${quick.id}/revoke`, {});
      await startAdapter();
      await revokedFinding("right after revoke", quick);
    });
    section = "audit: vault for a revoked mandate (after the Gateway confirmed)";
    await guarded("revoked, after the grace period", async () => {
      await sleep(Math.max(0, lateAt + 4 * 60_000 - Date.now()));
      await revokedFinding("after the Gateway confirmed 'no_vault'", late);
    });
  } finally {
    for (const name of [...children.keys()].reverse()) await stop(name);
  }
  const bad = rows.filter((r) => r.verdict === "FAIL").length;
  const out = process.argv.find((a) => a.startsWith("--out="))?.slice(6) ?? path.join(dataDir, "results.json");
  writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), mint: pub.devgelMint, owner: pub.owner.wallet, rows }, null, 2));
  writeFileSync(out.replace(/\.json$/, "") + ".log", logs.join("\n"));
  console.log(`\n${rows.length} records, ${bad} FAIL. owner spent ${(solBefore - (await balance(owner.publicKey.base58))) / 1e9} SOL. results: ${out}`);
  return bad ? 1 : 0;
}

process.exit(await main());
