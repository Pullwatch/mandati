// End-to-end proof on Solana devnet with your own keys (run scripts/solana/setup-own-devnet.ts first).
//   node scripts/solana/devnet-flow.ts [--out=<file.json>]
// Starts merchants, tbc-sim, approver-bot (mock), gateway (own temporary database) and solana-adapter
// from this clone, drives the vault rules and re-checks the findings of services/solana-adapter/AUDIT.md
// against the fixes of PR #18 (cumulative step-up, live-mandate check, taken vault address), and
// records what really happened. Needs ports 4000, 4100, 4300, 4600, 5001-5003 free.
// Verdicts: PASS / FAIL (a finding that is no longer reproduced is a PASS). OBSERVED = recorded fact,
// not a check. Exit code 1 if any row is FAIL.
// Adapter rows with a made-up order id (or an order the Gateway has not authorized) expect the adapter's own
// refusal before anything is built or sent (SIGN_REFUSED ORDER_UNKNOWN / ORDER_NOT_AUTHORIZED, vault unchanged);
// the program's refusals are proven by the "agent key direct" rows, which skip the Gateway and the adapter.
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
function record(step: string, verdict: boolean | string, expected: string, got: string, signature?: string | null, vault?: unknown): boolean {
  const row: Row = { section, step, verdict: typeof verdict === "string" ? verdict : verdict ? "PASS" : "FAIL", expected, got: plain(got), ...(signature ? { signature, explorer: explorer("tx", signature) } : {}), ...(vault ? { vault } : {}) };
  rows.push(row);
  console.log(`[${row.verdict}] ${section} / ${step}\n    expected: ${expected}\n    got:      ${row.got}${row.explorer ? `\n    tx:       ${row.explorer}` : ""}${vault ? `\n    vault:    ${JSON.stringify(vault)}` : ""}`);
  return row.verdict === "PASS";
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

const signMandate = (o: Partial<IntentMandate>) => makeMandate({ allowedCategories: ["pharmacy", "grocery"], rails: ["solana"], ...o });
async function register(o: Partial<IntentMandate>): Promise<IntentMandate> {
  const signed = await signMandate(o);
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
const failedWith = (r: Reply, status: number, code: string) => r.status === status && r.body?.error?.code === code;
/** The adapter refused before building a transaction, for this reason. */
const signRefused = (r: Reply, reason: string) => failedWith(r, 422, "SIGN_REFUSED") && r.body.error.details?.reason === reason;
/** Both views were read and the vault did not move (spent, receipts, balance). */
const unchanged = (a: any, b: any) =>
  Number.isSafeInteger(a?.spentTetri) && Number.isSafeInteger(b?.spentTetri) && a.spentTetri === b.spentTetri && a.receiptCount === b.receiptCount && a.vaultBalanceTetri === b.vaultBalanceTetri;
const NOT_SENT = "nothing built or sent, vault unchanged";
const reasonCodes = (d: any): string[] => (d?.reasons ?? []).map((x: any) => x.code);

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
    const before = await vaultView(m.id);
    const r = await pay(m.id, "kutaisi-grocery", before.remainingTetri + 1);
    const after = await vaultView(m.id);
    record("over-allowance payment, made-up order (adapter)", signRefused(r, "ORDER_UNKNOWN") && unchanged(before, after), `422 SIGN_REFUSED ORDER_UNKNOWN, ${NOT_SENT}`, shown(r), null, after);
  });
  await onChain("over-allowance payment (agent key direct)", "BudgetExceeded", () => directPay(vault, "kutaisi-grocery", 30_000, newId("ord")), m);

  await guarded("wrong merchant", async () => {
    const before = await vaultView(m.id);
    const r = await pay(m.id, "kutaisi-market", 5000);
    const after = await vaultView(m.id);
    record("wrong-merchant payment, made-up order (adapter)", signRefused(r, "ORDER_UNKNOWN") && unchanged(before, after), `422 SIGN_REFUSED ORDER_UNKNOWN, ${NOT_SENT}`, shown(r), null, after);
  });
  await onChain("wrong-merchant payment (agent key direct)", "MerchantNotAllowed", () => directPay(vault, "kutaisi-market", 5000, newId("ord")), m);

  await guarded("co-sign", async () => {
    const d = await authorize(await cart(m.id, "kutaisi-pharmacy", 8000, 12_000));
    if (d.decision !== "STEP_UP") throw new Error(`expected STEP_UP, got ${d.decision}`);
    const waiting = await order(d.orderId);
    const before = await vaultView(m.id);
    const r = await pay(m.id, waiting.merchantId, waiting.amountTetri, waiting.id);
    const after = await vaultView(m.id);
    // A real Gateway order, but still pending_approval: not authorized yet.
    record("above threshold, approval still pending (adapter)", signRefused(r, "ORDER_NOT_AUTHORIZED") && unchanged(before, after), `422 SIGN_REFUSED ORDER_NOT_AUTHORIZED, ${NOT_SENT}`, shown(r), null, after);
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
    // Only the vault is revoked; the Gateway still calls the mandate live, so the live-mandate check passes.
    // The made-up order is then refused by the adapter; the program's Revoked is proven by the agent-key row below.
    const p = await pay(m.id, "kutaisi-grocery", 100);
    const later = await vaultView(m.id);
    record("payment after vault revoke, mandate still live at the Gateway, made-up order (adapter)", signRefused(p, "ORDER_UNKNOWN") && unchanged(after, later), `422 SIGN_REFUSED ORDER_UNKNOWN, ${NOT_SENT}`, shown(p), null, later);
  });
  await onChain("payment after revoke (agent key direct)", "Revoked", () => directPay(vault, "kutaisi-grocery", 100, newId("ord")), m);

  await guarded("revoke at the Gateway", async () => {
    const r = await call("POST", `${G}/mandates/${m.id}/revoke`, {});
    const view = (await call("GET", `${G}/mandates/${m.id}/revocation`)).body;
    record("revoke the mandate at the Gateway", r.status === 200, "HTTP 200", `HTTP ${r.status}; revocation ${view?.status} (solana ${view?.rails?.solana?.state})`);
    // Live-mandate check (PR #18): the adapter itself refuses now, before anything is built or signed.
    const p = await pay(m.id, "kutaisi-grocery", 100);
    record("payment after the mandate is revoked (adapter)", failedWith(p, 409, "MANDATE_REVOKED"), "409 MANDATE_REVOKED, nothing signed", shown(p), null, await vaultView(m.id));
  });
}

async function tokens(wallet: string): Promise<number> {
  const data = await rpc.getAccountData(associatedTokenAddress(pubkey(wallet), mint));
  return data ? Number(Buffer.from(data).readBigUInt64LE(64)) : 0;
}

/** AUDIT.md finding 2, fixed in the Gateway (R-CUMULATIVE): the payment that takes the total over the threshold must ask. */
async function splitCheck() {
  section = "audit: split payments (R-CUMULATIVE)";
  const m = await register({ budgetTetri: 20_000, stepUpAboveTetri: 8_000 });
  await ensureVault(m);
  const d1 = await authorize(await cart(m.id, "kutaisi-grocery", 5000, 8000));
  const o1 = await order(d1.orderId);
  const part1 = record("part 1 through the Gateway (under the threshold)", d1.decision === "ALLOW" && o1.status === "captured", "ALLOW, captured on devnet", `${d1.decision} ${o1.amountTetri} tetri -> ${o1.status}`, o1.status === "captured" ? o1.railRef : null, await vaultView(m.id));

  const d2 = await authorize(await cart(m.id, "kutaisi-grocery", 5000, 8000));
  const o2 = await order(d2.orderId);
  const v2 = await vaultView(m.id);
  const asked = d2.decision === "STEP_UP" && reasonCodes(d2).includes("CUMULATIVE_STEP_UP_THRESHOLD") && o2.status === "pending_approval" && !!d2.approvalId && v2.spentTetri === o1.amountTetri;
  record("part 2: the cumulative total passes the threshold", asked, "STEP_UP CUMULATIVE_STEP_UP_THRESHOLD, pending_approval, no money moved", `${d2.decision} [${reasonCodes(d2).join(",")}] ${o2.amountTetri} tetri -> ${o2.status}, approvalId ${d2.approvalId ?? "none"}; spent ${v2.spentTetri} (part 1: ${o1.amountTetri})`, null, v2);

  await guarded("part 2 approval", async () => {
    const decided = await call("POST", `${G}/approvals/${d2.approvalId}/decide`, { approve: true, decidedBy: "devnet-flow" });
    const paid = await order(d2.orderId);
    record("part 2 after approval", paid.status === "captured", "captured on devnet", `decide HTTP ${decided.status}; ${paid.amountTetri} tetri -> ${paid.status}`, paid.status === "captured" ? paid.railRef : null, await vaultView(m.id));
  });

  // Was KNOWN OPEN (AUDIT.md finding 2): the adapter paid a made-up order at or under the threshold. It now refuses
  // without the Gateway's decision. The program's threshold is still per transaction (agent key direct is not covered).
  const beforeExtra = await vaultView(m.id);
  const extra = await pay(m.id, "kutaisi-grocery", 4000);
  const afterExtra = await vaultView(m.id);
  record("adapter called directly, order unknown to the Gateway, at or under the threshold", signRefused(extra, "ORDER_UNKNOWN") && unchanged(beforeExtra, afterExtra), `422 SIGN_REFUSED ORDER_UNKNOWN, ${NOT_SENT}`, shown(extra), extra.body?.signature, afterExtra);

  record("REGRESSION: splitting no longer avoids the approval threshold", part1 && asked, "the Gateway asks once the total passes the threshold", `${o1.amountTetri} + ${o2.amountTetri} tetri against threshold 8000: part 2 was ${d2.decision} [${reasonCodes(d2).join(",")}]`);
  await adapter("POST", `/vaults/${m.id}/revoke`, {});
}

/** AUDIT.md finding "vault for a revoked mandate", fixed in the adapter: no vault is created, nothing is paid. */
async function revokedCheck(label: string, m: IntentMandate) {
  section = `audit: vault for a revoked mandate (${label})`;
  const view = async () => (await call("GET", `${G}/mandates/${m.id}/revocation`)).body;
  const before = await view();
  const g = (await call("GET", `${G}/mandates/${m.id}`)).body;
  const made = await adapter("POST", "/vaults", await vaultBody(m));
  const context = `Gateway status ${g.status}, revocation ${before.status} (solana ${before.rails?.solana?.state}); adapter ${shown(made)}`;
  const refused = record("POST /vaults for a mandate the Gateway reports revoked (adapter)", failedWith(made, 409, "MANDATE_REVOKED"), "409 MANDATE_REVOKED, no vault", context, made.body?.signature);
  const absent = await adapter("GET", `/vaults/${m.id}`);
  const none = record("no vault exists on chain for it", failedWith(absent, 404, "VAULT_NOT_FOUND"), "404 VAULT_NOT_FOUND", shown(absent));
  const p = await pay(m.id, "kutaisi-grocery", 5000);
  const noPay = record("payment for it, adapter called directly", p.status >= 400, "refused (no vault, or MANDATE_REVOKED)", shown(p), p.body?.signature);
  if (made.status < 300) {
    const r = await adapter("POST", `/vaults/${m.id}/revoke`, {});
    record("cleanup: revoke by hand", r.status === 200, "HTTP 200", shown(r), r.body?.signature, await vaultView(m.id));
  }
  const after = await view();
  record("REGRESSION: the adapter no longer creates a vault for a revoked mandate", refused && none && noPay, "refused, no vault, no payment", `Gateway revocation ${after.status} (solana ${after.rails?.solana?.state})`);
}

/** AUDIT.md finding 3, detected and reported (not prevented): a stranger took the vault address first. */
async function frontRunCheck() {
  section = "audit: vault address taken first";
  await startAdapter(); // the Gateway asks it for the vault at registration, so it must run before the mandate is registered
  const attacker = ensureKey("attacker");
  const fake = ensureKey("attacker-mint");
  if ((await balance(attacker.publicKey.base58)) < 20_000_000) await sendSol(owner, attacker.publicKey, 30_000_000);
  if (!(await rpc.getAccountData(fake.publicKey))) await createMint(attacker, fake, attacker.publicKey);
  await fundTokens(attacker, fake.publicKey, attacker.publicKey, 100);
  const signed = await signMandate({ budgetTetri: 10_000, stepUpAboveTetri: 8_000 });
  const m = signed.mandate;
  const hash = Buffer.from(await mandateHash(m), "hex");
  const create = (by: Keypair, by_mint: typeof mint, budget: number) =>
    createVaultIx({ programId, owner: by.publicKey, mint: by_mint, ownerToken: associatedTokenAddress(by.publicKey, by_mint), args: { mandateHash: hash, mandateId: m.id, budget, stepUpAbove: 0, expiresAt: Math.floor(Date.now() / 1000) + 3600, agent: by.publicKey, approver: by.publicKey, merchants: [by.publicKey] } });
  const sig = await rpc.sendAndConfirm(attacker, [create(attacker, fake.publicKey, 1)]);
  record("a stranger (own key, own mint, 1 unit) creates the vault from the mandate hash alone", "OBSERVED", "-", `attacker ${attacker.publicKey.base58}`, sig);

  const ok: boolean[] = [];
  await guarded("Gateway registration", async () => {
    const reg = await call("POST", `${G}/mandates`, signed);
    const codes = ((reg.body?.railErrors ?? []) as { code: string }[]).map((e) => e.code);
    ok.push(record("Gateway registers the mandate and reports the taken vault", reg.status === 201 && codes.includes("VAULT_ADDRESS_TAKEN"), "201 with railErrors VAULT_ADDRESS_TAKEN", `HTTP ${reg.status} railErrors [${codes.join(",")}]`));
    const audit = (await call("GET", `${G}/audit?mandateId=${m.id}`)).body;
    const logged = Array.isArray(audit) && audit.some((e: any) => e.type === "rail.failed" && e.payload?.code === "VAULT_ADDRESS_TAKEN");
    ok.push(record("the audit chain records rail.failed VAULT_ADDRESS_TAKEN", logged, "a rail.failed entry with payload.code VAULT_ADDRESS_TAKEN", `${Array.isArray(audit) ? audit.length : "no"} audit entries, entry found: ${logged}`));
    const d = await authorize(await cart(m.id, "kutaisi-grocery", 1000, 4000));
    ok.push(record("solana payment through the Gateway (R-VAULT)", d.decision === "BLOCK" && reasonCodes(d).includes("VAULT_ADDRESS_TAKEN"), "BLOCK VAULT_ADDRESS_TAKEN", `${d.decision} [${reasonCodes(d).join(",")}]`));
  });
  await guarded("adapter", async () => {
    const made = await adapter("POST", "/vaults", await vaultBody(m));
    const owned = made.body?.error?.details?.owner === attacker.publicKey.base58;
    ok.push(record("the real adapter asks for the vault", failedWith(made, 409, "VAULT_ADDRESS_TAKEN") && owned, "409 VAULT_ADDRESS_TAKEN naming the stranger as owner", `${shown(made)}; reported owner ${made.body?.error?.details?.owner ?? "none"}`));
    const read = await adapter("GET", `/vaults/${m.id}`);
    ok.push(record("reading the vault (adapter)", failedWith(read, 409, "VAULT_ADDRESS_TAKEN"), "409 VAULT_ADDRESS_TAKEN, the stranger's vault is not shown as ours", shown(read)));
    // The Gateway BLOCKs every Solana payment of this mandate (R-VAULT), so only a made-up order can be tried here.
    const p = await pay(m.id, "kutaisi-grocery", 5000);
    ok.push(record("payment through the adapter, made-up order", signRefused(p, "ORDER_UNKNOWN") && !p.body?.signature, "422 SIGN_REFUSED ORDER_UNKNOWN, nothing sent to the stranger's vault", shown(p)));
    const r = await adapter("POST", `/vaults/${m.id}/revoke`, {});
    ok.push(record("revoke by the real owner (adapter)", failedWith(r, 409, "VAULT_ADDRESS_TAKEN"), "409 VAULT_ADDRESS_TAKEN, nothing sent (a stranger's vault is not ours to close)", shown(r)));
  });
  let own = "created";
  try {
    await rpc.sendAndConfirm(owner, [create(owner, mint, m.budgetTetri)]);
  } catch (e) {
    own = e instanceof TxError ? programErrorName(e.err, e.logs) : String(e);
  }
  record("the real owner creates the vault directly (limit of detection: needs a program change)", "OBSERVED", "AccountAlreadyExists: the real vault can never be created at that address (AUDIT.md follow-up for Luka)", own, null, await vaultView(m.id));
  record("REGRESSION: a taken vault address is detected and reported, never trusted", ok.length === 7 && ok.every(Boolean), "registration, audit, Gateway BLOCK and every adapter answer as above", `${ok.filter(Boolean).length} of 7 checks passed; the stranger's vault is left alone`);
}

/** PR #18: with the Gateway down the adapter pays nothing and creates nothing (fail closed). */
async function gatewayDownCheck() {
  section = "fails closed: Gateway down";
  const m = await register({ budgetTetri: 10_000, stepUpAboveTetri: 8_000 });
  await ensureVault(m);
  const before = await vaultView(m.id);
  const down: boolean[] = [];
  await stop("gateway");
  try {
    // call(), not adapter(): a 502 is the expected answer here and must not be retried.
    const p = await call("POST", `${A}/payments`, { orderId: newId("ord"), mandateId: m.id, merchantId: "kutaisi-grocery", amountTetri: 1000 });
    down.push(record("payment with the Gateway down (adapter)", failedWith(p, 502, "GATEWAY_UNREACHABLE"), "502 GATEWAY_UNREACHABLE, nothing signed", shown(p)));
    const v = await call("POST", `${A}/vaults`, await vaultBody(m));
    down.push(record("vault creation with the Gateway down (adapter)", failedWith(v, 502, "GATEWAY_UNREACHABLE"), "502 GATEWAY_UNREACHABLE, nothing sent", shown(v)));
  } catch (e) {
    record("adapter with the Gateway down", false, "the adapter answers 502", e instanceof Error ? e.message : String(e));
  } finally {
    await start("gateway", "gateway", 4000, "gateway");
  }
  const after = await vaultView(m.id);
  record("no money moved while the Gateway was down", down.length === 2 && after.spentTetri === before.spentTetri, `spent unchanged at ${before.spentTetri}`, `spent ${before.spentTetri} -> ${after.spentTetri}`, null, after);
  await adapter("POST", `/vaults/${m.id}/revoke`, {});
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
    await guarded("front run", frontRunCheck); // starts the adapter
    if (!children.has("solana-adapter")) await startAdapter();
    await guarded("core flow", coreFlow);
    await guarded("split payments", splitCheck);
    section = "audit: vault for a revoked mandate (right after revoke)";
    await guarded("revoked, immediately", async () => {
      await stop("solana-adapter");
      const quick = await register({ budgetTetri: 10_000, stepUpAboveTetri: 8_000 });
      await call("POST", `${G}/mandates/${quick.id}/revoke`, {});
      await startAdapter();
      await revokedCheck("right after revoke", quick);
    });
    section = "audit: vault for a revoked mandate (after the Gateway confirmed)";
    await guarded("revoked, after the grace period", async () => {
      await sleep(Math.max(0, lateAt + 4 * 60_000 - Date.now()));
      await revokedCheck("after the Gateway confirmed 'no_vault'", late);
    });
    // Last: restarting the Gateway must not disturb the revocation retries the two cases above wait for.
    await guarded("Gateway down", gatewayDownCheck);
  } finally {
    for (const name of [...children.keys()].reverse()) await stop(name);
  }
  const bad = rows.filter((r) => r.verdict === "FAIL").length;
  const out = process.argv.find((a) => a.startsWith("--out="))?.slice(6) ?? path.join(dataDir, "results.json");
  writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), mint: pub.devgelMint, owner: pub.owner.wallet, rows }, null, 2));
  writeFileSync(out.replace(/\.json$/, "") + ".log", logs.join("\n"));
  const count = (v: string) => rows.filter((r) => r.verdict === v).length;
  console.log(`\n${rows.length} records (${count("PASS")} PASS, ${count("OBSERVED")} OBSERVED), ${bad} FAIL. owner spent ${(solBefore - (await balance(owner.publicKey.base58))) / 1e9} SOL. results: ${out}`);
  return bad ? 1 : 0;
}

process.exit(await main());
