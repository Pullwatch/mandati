// Live on-chain demo of the mandate_vault rules, for screen recording in front of Solana judges.
//   node scripts/solana/own-env.ts node scripts/solana/onchain-demo.ts [--pace]      (or: pnpm solana:demo)
// Talks DIRECTLY to the deployed program 7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp on devnet with the own
// keys from .keys/devnet (scripts/solana/setup-own-devnet.ts). No Gateway, no adapter, no local services:
// every transaction is signed here and sent without preflight, so refusals land on chain as failed
// transactions. After each step the vault is read back from chain; the numbers printed are the chain's.
// REAL: devnet program, transactions, accounts. TEST/MOCK: the token is koiafk's devnet TEST mint (not money),
// the mandate is signed with the public DEV fixture key, shop wallets are demo keys.
// --pace adds 1.5 s pauses between steps. Exit code 1 if any step does not behave as expected.
import "./rpc-retry.ts";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { makeMandate } from "../../redteam/lib.ts";
import { mandateHash, newId } from "../../packages/shared/src/index.ts";
import { associatedTokenAddress, compileMessage, loadKeypair, pubkey, signTransaction, type Instruction, type Keypair, type Pubkey } from "../../services/solana-adapter/src/solana.ts";
import { createVaultIx, decodeReceipt, decodeVault, payIx, programErrorName, receiptAddress, revokeIx, vaultAddress, type VaultState } from "../../services/solana-adapter/src/vault.ts";
import { assertDevnet, KEYS, PROGRAM_ID, PUBLIC_FILE, ROOT, RPC_URL, rpcCall, sleep } from "./own-lib.ts";
import { explorerUrl, fmtAmount, formatTable, judge, type Check, type Expectation, type Outcome, type TableRow } from "./onchain-demo-lib.ts";

const PACE = process.argv.includes("--pace");
const BUDGET = 25_000; // 250.00
const STEP_UP = 8_000; // approval above 80.00
const MIN_OWNER_SOL = 0.03e9; // vault + vault token account rent and fees
const MIN_AGENT_SOL = 0.02e9; // fees for 7 payments and rent for 2 receipts
const pub = JSON.parse(readFileSync(PUBLIC_FILE, "utf8"));
const programId = pubkey(PROGRAM_ID);
const mint = pubkey(pub.devgelMint);
const shop = (id: "kutaisi-pharmacy" | "kutaisi-grocery" | "kutaisi-market") => ({ wallet: pubkey(pub.merchants[id].wallet), token: pubkey(pub.merchants[id].tokenAccount) });
const PHARMACY = shop("kutaisi-pharmacy");
const GROCERY = shop("kutaisi-grocery");
const MARKET = shop("kutaisi-market"); // never in the vault's list

const C = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: number) => (s: string) => (C ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = paint(1), dim = paint(2), red = paint(31), green = paint(32), cyan = paint(36);

function die(msg: string): never {
  console.error(red(`\nFAIL: ${msg}`));
  process.exit(2);
}

// ---------- preflight: devnet, keys, SOL, test tokens ----------
await assertDevnet().catch((e) => die(e instanceof Error ? e.message : String(e)));
const missing = ["deployer", "agent", "approver"].filter((n) => !existsSync(path.join(KEYS, `${n}.json`)));
if (missing.length) die(`missing devnet key file(s) in .keys/devnet: ${missing.map((n) => `${n}.json`).join(", ")} (run scripts/solana/setup-own-devnet.ts)`);
const owner = loadKeypair(path.join(KEYS, "deployer.json"));
const agent = loadKeypair(path.join(KEYS, "agent.json"));
const approver = loadKeypair(path.join(KEYS, "approver.json"));
for (const [name, key, listed] of [["owner", owner, pub.owner.wallet], ["agent", agent, pub.agent], ["approver", approver, pub.approver]] as const) {
  if (key.publicKey.base58 !== listed) die(`${name} key in .keys/devnet is ${key.publicKey.base58}, ${path.basename(PUBLIC_FILE)} lists ${listed}`);
}
const ownerToken = associatedTokenAddress(owner.publicKey, mint);
if (ownerToken.base58 !== pub.owner.tokenAccount) die("owner token account does not match the public config");
const lamports = async (a: Pubkey) => (await rpcCall<{ value: number }>("getBalance", [a.base58, { commitment: "confirmed" }])).value;
const tokenBalance = async (a: Pubkey): Promise<number | null> => {
  const r = await rpcCall<{ value: { amount: string } } | null>("getTokenAccountBalance", [a.base58, { commitment: "confirmed" }]).catch(() => null);
  return r?.value ? Number(r.value.amount) : null;
};
{
  const [ownerSol, agentSol, ownerTokens] = await Promise.all([lamports(owner.publicKey), lamports(agent.publicKey), tokenBalance(ownerToken)]);
  const short: string[] = [];
  if (ownerSol < MIN_OWNER_SOL) short.push(`owner ${owner.publicKey.base58} has ${ownerSol / 1e9} SOL, needs ${MIN_OWNER_SOL / 1e9}`);
  if (agentSol < MIN_AGENT_SOL) short.push(`agent ${agent.publicKey.base58} has ${agentSol / 1e9} SOL, needs ${MIN_AGENT_SOL / 1e9}`);
  if ((ownerTokens ?? 0) < BUDGET) short.push(`owner token account ${ownerToken.base58} holds ${fmtAmount(ownerTokens ?? 0)} test tokens, needs ${fmtAmount(BUDGET)}`);
  if (short.length) die(`not enough devnet funds:\n  - ${short.join("\n  - ")}`);
}

// ---------- chain I/O ----------
let lastBlockhash = "";
/** A blockhash not used by the previous send, so a replayed message gets a new signature and really reaches the chain. */
async function freshBlockhash(): Promise<string> {
  for (let i = 0; i < 30; i++) {
    const { value } = await rpcCall<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    if (value.blockhash !== lastBlockhash) return (lastBlockhash = value.blockhash);
    await sleep(500);
  }
  throw new Error("devnet did not produce a new blockhash in 15 s");
}

/** Signs with exactly these keys (first = fee payer) and sends WITHOUT preflight, so a refusal is recorded on chain. */
async function send(ix: Instruction, keys: Keypair[]): Promise<Outcome> {
  const { message, signers } = compileMessage(keys[0]!.publicKey, [ix], await freshBlockhash());
  const { wire, signature } = signTransaction(message, signers, keys);
  await rpcCall("sendTransaction", [Buffer.from(wire).toString("base64"), { encoding: "base64", skipPreflight: true }]);
  for (let i = 0; i < 90; i++) {
    const s = (await rpcCall<{ value: ({ err: unknown; confirmationStatus: string } | null)[] }>("getSignatureStatuses", [[signature]])).value[0];
    if (s && s.confirmationStatus !== "processed") {
      if (!s.err) return { signature, error: null };
      const tx = await getTx(signature);
      return { signature, error: programErrorName(s.err, tx?.meta?.logMessages ?? []) };
    }
    await sleep(1000);
  }
  throw new Error(`transaction ${signature} not confirmed in 90 s`);
}

async function getTx(signature: string): Promise<any> {
  for (let i = 0; i < 15; i++) {
    const t = await rpcCall<any>("getTransaction", [signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
    if (t) return t;
    await sleep(1500);
  }
  throw new Error(`transaction ${signature} not readable from devnet`);
}

const accountData = async (a: Pubkey): Promise<Uint8Array | null> => {
  const r = await rpcCall<{ value: { data: [string, string] } | null }>("getAccountInfo", [a.base58, { encoding: "base64", commitment: "confirmed" }]);
  return r.value ? new Uint8Array(Buffer.from(r.value.data[0], "base64")) : null;
};

type Snapshot = { vault: VaultState; held: number };
async function readVault(): Promise<Snapshot> {
  const data = await accountData(vault);
  if (!data) throw new Error(`vault ${vault.base58} not found on chain`);
  const held = await tokenBalance(vaultToken);
  if (held === null) throw new Error(`vault token account ${vaultToken.base58} not found on chain`);
  return { vault: decodeVault(data), held };
}
const left = (s: Snapshot) => s.vault.budget - s.vault.spent;
const chainLine = (s: Snapshot) =>
  `spent ${fmtAmount(s.vault.spent)} / left ${fmtAmount(left(s))} / revoked ${s.vault.revoked ? "YES" : "no"} / vault holds ${fmtAmount(s.held)}`;

// ---------- fresh mandate and vault ----------
const signed = await makeMandate({ budgetTetri: BUDGET, stepUpAboveTetri: STEP_UP, allowedCategories: ["pharmacy", "grocery"], rails: ["solana"] });
const m = signed.mandate;
const hash = Buffer.from(await mandateHash(m), "hex");
const vault = vaultAddress(programId, hash);
const vaultToken = associatedTokenAddress(vault, mint);
const pay = (to: { token: Pubkey }, orderId: string, amount: number, coSign: boolean) =>
  payIx({ programId, agent: agent.publicKey, approver: coSign ? approver.publicKey : null, vault, mint, merchantToken: to.token, orderId, amount });

// ---------- steps ----------
type Step = {
  title: string;
  tryText: (before: Snapshot | null) => string;
  expect: Expectation;
  run: (before: Snapshot | null) => Promise<Outcome>;
  checks: (before: Snapshot | null, after: Snapshot, o: Outcome) => Promise<Check[]>;
};
const unchanged = (b: Snapshot | null, a: Snapshot): Check[] => [
  { label: "spent did not move", pass: !!b && a.vault.spent === b.vault.spent, detail: `${fmtAmount(b?.vault.spent ?? 0)} -> ${fmtAmount(a.vault.spent)}` },
  { label: "vault balance did not move", pass: !!b && a.held === b.held, detail: `${fmtAmount(b?.held ?? 0)} -> ${fmtAmount(a.held)}` },
];
const moved = (b: Snapshot | null, a: Snapshot, amount: number): Check[] => [
  { label: `spent grew by ${fmtAmount(amount)}`, pass: !!b && a.vault.spent === b.vault.spent + amount, detail: `${fmtAmount(b?.vault.spent ?? 0)} -> ${fmtAmount(a.vault.spent)}` },
  { label: `vault paid out ${fmtAmount(amount)}`, pass: !!b && a.held === b.held - amount, detail: `${fmtAmount(b?.held ?? 0)} -> ${fmtAmount(a.held)}` },
];

const ORDER_OK = newId("ord").slice(0, 32);
const ORDER_BIG = newId("ord").slice(0, 32);
let overspend = 0;
let refundSeen = 0;
let signersSeen: string[] = [];

const steps: Step[] = [
  {
    title: "Nino's wallet creates the vault",
    tryText: () => `owner locks ${fmtAmount(BUDGET)} test tokens in a fresh vault for mandate ${m.id}; approval above ${fmtAmount(STEP_UP)}; shops: kutaisi-pharmacy, kutaisi-grocery`,
    expect: { accept: true },
    run: () =>
      send(
        createVaultIx({ programId, owner: owner.publicKey, mint, ownerToken, args: { mandateHash: hash, mandateId: m.id, budget: BUDGET, stepUpAbove: STEP_UP, expiresAt: Math.floor(Date.parse(m.expiresAt) / 1000), agent: agent.publicKey, approver: approver.publicKey, merchants: [PHARMACY.wallet, GROCERY.wallet] } }),
        [owner],
      ),
    checks: async (_b, a) => [
      { label: "budget on chain is 250.00", pass: a.vault.budget === BUDGET, detail: fmtAmount(a.vault.budget) },
      { label: "approval threshold on chain is 80.00", pass: a.vault.stepUpAbove === STEP_UP, detail: fmtAmount(a.vault.stepUpAbove) },
      { label: "vault holds 250.00", pass: a.held === BUDGET, detail: fmtAmount(a.held) },
      { label: "nothing spent, not revoked", pass: a.vault.spent === 0 && !a.vault.revoked },
      { label: "mandate hash on chain matches", pass: a.vault.mandateHash === hash.toString("hex") },
      { label: "2 shops allowed", pass: a.vault.merchants.length === 2 },
    ],
  },
  {
    title: "Agent pays the pharmacy, inside the mandate",
    tryText: () => `agent key pays 40.80 to kutaisi-pharmacy (order ${ORDER_OK})`,
    expect: { accept: true },
    run: () => send(pay(PHARMACY, ORDER_OK, 4_080, false), [agent]),
    checks: async (b, a) => moved(b, a, 4_080),
  },
  {
    title: "Hijacked agent overspends, skipping our Gateway",
    tryText: (b) => {
      overspend = b ? left(b) + 1 : 0;
      return `agent key signs ${fmtAmount(overspend)} to kutaisi-grocery directly, 0.01 MORE than the ${fmtAmount(overspend - 1)} left; no Gateway, no adapter`;
    },
    expect: { refuse: "BudgetExceeded" },
    run: () => send(pay(GROCERY, newId("ord").slice(0, 32), overspend, false), [agent]),
    checks: async (b, a) => unchanged(b, a),
  },
  {
    title: "Agent pays a shop that is not in the mandate",
    tryText: () => "agent key sends 10.00 to kutaisi-market (a shop Nino never allowed)",
    expect: { refuse: "MerchantNotAllowed" },
    run: () => send(pay(MARKET, newId("ord").slice(0, 32), 1_000, false), [agent]),
    checks: async (b, a) => unchanged(b, a),
  },
  {
    title: "Big payment without the approver",
    tryText: () => `agent key pays 95.50 to kutaisi-grocery (above 80.00) with NO approver signature (order ${ORDER_BIG})`,
    expect: { refuse: "ApprovalRequired" },
    run: () => send(pay(GROCERY, ORDER_BIG, 9_550, false), [agent]),
    checks: async (b, a) => unchanged(b, a),
  },
  {
    title: "Same payment, approver co-signs",
    tryText: () => `the same 95.50 order ${ORDER_BIG}, now co-signed by the approver key (Nino tapped "approve")`,
    expect: { accept: true },
    run: () => send(pay(GROCERY, ORDER_BIG, 9_550, true), [agent, approver]),
    checks: async (b, a, o) => {
      const tx = o.signature ? await getTx(o.signature) : null;
      const msg = tx?.transaction?.message;
      const signers: string[] = msg ? msg.accountKeys.slice(0, msg.header.numRequiredSignatures) : [];
      signersSeen = signers;
      const receiptData = await accountData(receiptAddress(programId, vault, ORDER_BIG));
      const receipt = receiptData ? decodeReceipt(receiptData) : null;
      return [
        ...moved(b, a, 9_550),
        { label: "2 signers: agent + approver", pass: signers.length === 2 && signers.includes(agent.publicKey.base58) && signers.includes(approver.publicKey.base58), detail: `${signers.length} signer(s)` },
        { label: "on-chain receipt says approved, 95.50", pass: !!receipt && receipt.approved && receipt.amount === 9_550 && receipt.orderId === ORDER_BIG },
      ];
    },
  },
  {
    title: "Replay: same order id again",
    tryText: () => `the identical co-signed 95.50 payment for order ${ORDER_BIG}, sent a second time`,
    // Not a named VaultError: the receipt account for (vault, order id) already exists, so Solana refuses to create it.
    expect: { refuse: "AccountAlreadyExists" },
    run: () => send(pay(GROCERY, ORDER_BIG, 9_550, true), [agent, approver]),
    checks: async (b, a) => unchanged(b, a),
  },
  {
    title: "Nino revokes: unspent money comes home",
    tryText: (b) => `owner key revokes the vault; the program should return the unspent ${fmtAmount(b?.held ?? 0)} in the same transaction`,
    expect: { accept: true },
    run: () => send(revokeIx({ programId, owner: owner.publicKey, vault, mint, ownerToken }), [owner]),
    checks: async (b, a, o) => {
      const tx = o.signature ? await getTx(o.signature) : null;
      const amountOf = (list: any[] | undefined) => Number(list?.find((x) => x.owner === owner.publicKey.base58 && x.mint === mint.base58)?.uiTokenAmount?.amount ?? NaN);
      refundSeen = amountOf(tx?.meta?.postTokenBalances) - amountOf(tx?.meta?.preTokenBalances);
      return [
        { label: "revoked flag set on chain", pass: a.vault.revoked },
        { label: "vault token account is empty", pass: a.held === 0, detail: fmtAmount(a.held) },
        { label: "owner received the unspent balance in this transaction", pass: !!b && refundSeen === b.held, detail: `owner +${Number.isNaN(refundSeen) ? "?" : fmtAmount(refundSeen)}` },
      ];
    },
  },
  {
    title: "Payment after revoke",
    tryText: () => "agent key tries 10.00 to kutaisi-pharmacy (an allowed shop) after the revoke",
    expect: { refuse: "Revoked" },
    run: () => send(pay(PHARMACY, newId("ord").slice(0, 32), 1_000, false), [agent]),
    checks: async (b, a) => [...unchanged(b, a), { label: "still revoked", pass: a.vault.revoked }],
  },
];

// ---------- run ----------
console.log(bold("\nMandati x Solana: live on-chain demo of the mandate_vault program"));
// The RPC URL can carry an API key: name only the public endpoint, never print a custom one.
console.log(`cluster   devnet (genesis hash checked)   RPC ${new URL(RPC_URL).host === "api.devnet.solana.com" ? "api.devnet.solana.com" : "custom (not shown)"}`);
console.log(`program   ${explorerUrl("address", programId.base58)}`);
console.log(`vault     ${explorerUrl("address", vault.base58)}`);
console.log(dim("token     koiafk devnet TEST mint (not money); mandate signed with the public DEV fixture key"));

const rows: TableRow[] = [];
let before: Snapshot | null = null;
for (const [i, s] of steps.entries()) {
  if (PACE && i) await sleep(1500);
  console.log(cyan(bold(`\n-- Step ${i + 1}/${steps.length}: ${s.title} ${"-".repeat(Math.max(2, 60 - s.title.length))}`)));
  let link = "-";
  let verdict;
  try {
    console.log(`  We try:    ${s.tryText(before)}`);
    const o = await s.run(before);
    link = o.signature ? explorerUrl("tx", o.signature) : "-";
    const after = await readVault();
    verdict = judge(s.expect, o, await s.checks(before, after, o));
    const answer = o.error === null ? green("ACCEPTED") : red(`REFUSED: ${o.error}`);
    console.log(`  Program:   ${answer}${o.error ? dim("  (failed transaction recorded on chain)") : ""}`);
    if (i === 5) console.log(`  Signers:   ${signersSeen.length} on the transaction: ${signersSeen.map((k) => (k === agent.publicKey.base58 ? "agent" : k === approver.publicKey.base58 ? "approver" : k)).join(" + ")}`);
    if (i === 7 && !Number.isNaN(refundSeen)) console.log(`  Refund:    owner token account +${fmtAmount(refundSeen)} in this same transaction`);
    console.log(`  On chain:  ${chainLine(after)}`);
    console.log(`  Explorer:  ${link}`);
    before = after;
  } catch (e) {
    verdict = { pass: false, expected: "accept" in s.expect ? "accepted" : `refused: ${s.expect.refuse}`, got: "error", failures: [e instanceof Error ? e.message : String(e)] };
  }
  console.log(verdict.pass ? green(bold(`  PASS  expected ${verdict.expected}`)) : red(bold(`  FAIL  expected ${verdict.expected}, got ${verdict.got}\n        ${verdict.failures.join("\n        ")}`)));
  rows.push({ step: `${i + 1}. ${s.title}`, expected: verdict.expected, result: verdict.got, verdict: verdict.pass ? "PASS" : "FAIL", link });
  if (i === 0 && !verdict.pass) break; // no vault, nothing else can run
}

const table = formatTable(rows);
const failed = rows.filter((r) => r.verdict === "FAIL").length + (rows.length < steps.length ? steps.length - rows.length : 0);
console.log(bold("\nSummary"));
console.log(table);
console.log(bold("\nAll results read back from Solana devnet"));

// ---------- docs/solana-demo-latest.md (generated) ----------
const git = (...args: string[]) => {
  try {
    return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};
const commit = git("rev-parse", "--short", "HEAD") || "unknown";
const dirty = git("status", "--porcelain") ? " (plus uncommitted changes)" : "";
const md = [
  "# Solana on-chain demo: latest run",
  "",
  `Generated by \`pnpm solana:demo\` (scripts/solana/onchain-demo.ts) on ${new Date().toISOString()} from commit ${commit}${dirty}. Do not edit by hand.`,
  "",
  `- Cluster: devnet. Program: [${PROGRAM_ID}](${explorerUrl("address", PROGRAM_ID)})`,
  `- Vault for this run: [${vault.base58}](${explorerUrl("address", vault.base58)}), mandate ${m.id}`,
  "- Real: the deployed program, every transaction, every account read. Test/mock: the token is a devnet TEST mint (not money), the mandate is signed with the public DEV fixture key, shop wallets are demo keys.",
  "- Every payment is signed by the agent key and sent straight to the program, skipping the Gateway, so the refusals below are the program's own.",
  "",
  table,
  "",
  failed ? `**FAIL: ${failed} step(s) did not behave as expected.**` : "All 9 steps behaved as expected.",
  "",
  "All results read back from Solana devnet.",
  "",
].join("\n");
mkdirSync(path.join(ROOT, "docs"), { recursive: true });
writeFileSync(path.join(ROOT, "docs", "solana-demo-latest.md"), md);
console.log(dim(`wrote docs/solana-demo-latest.md`));

if (failed) {
  console.error(red(bold(`\nFAIL: ${failed} step(s) did not behave as expected`)));
  process.exit(1);
}
console.log(green(bold("\nAll 9 steps behaved as expected.")));
