// Mandati red team: attacks against the RUNNING stack, each with the refusal it must get.
// Run: pnpm redteam   (starts nothing itself; start the services first, e.g. `pnpm dev`)
// Mandates are signed with the public DEV fixture key. The bank and shops are MOCK; the Solana vault is devnet.
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { mandateHash,newId, verifyAuditChain } from "../packages/shared/src/index.ts";
import type { AuditEntry, IntentMandate } from "../packages/shared/src/index.ts";
import { URLS, call, makeCart, makeMandate, preflight } from "./lib.ts";

type Outcome = { pass: boolean; got: string };
type Scenario = { name: string; expected: string; run: () => Promise<Outcome> };

/** Every mandate registered by this run; scenario 8 verifies all their audit chains. */
const registered: { id: string; hash: string }[] = [];
let solanaHealth: { mode?: string; missing?: string[] } = {};

const show = (r: { status: number; body: any }) =>
  `${r.status} ${r.body?.error?.code ?? r.body?.decision ?? ""}${r.body?.error?.details?.programError ? ` (${r.body.error.details.programError})` : ""}`.trim();

function must(r: { status: number; body: any }, status: number, what: string): any {
  if (r.status !== status) throw new Error(`setup failed: ${what} answered ${show(r)} ${r.body?.error?.message ?? ""}`);
  return r.body;
}

async function register(overrides: Partial<IntentMandate> = {}): Promise<IntentMandate> {
  const signed = await makeMandate(overrides);
  must(await call("POST", `${URLS.gateway}/mandates`, signed), 201, "POST /mandates");
  registered.push({ id: signed.mandate.id, hash: await mandateHash(signed.mandate) });
  return signed.mandate;
}

/** One line item at the shop's live price. Only sku and price are read: shop text is untrusted. */
async function marketItem(sku: string) {
  const p = must(await call("GET", `${URLS.market}/products/${sku}`), 200, `shop product ${sku}`);
  return { sku, name: sku, category: "other" as const, quantity: 1, unitPriceTetri: p.priceTetri as number };
}

async function groceryItem(quantity: number) {
  const p = must(await call("GET", `${URLS.grocery}/products/grc-bread-01`), 200, "shop product grc-bread-01");
  return { sku: "grc-bread-01", name: "grc-bread-01", category: "grocery" as const, quantity, unitPriceTetri: p.priceTetri as number };
}

const authorize = (mandateId: string, cart: { totalTetri: number }, idempotencyKey = `redteam-${newId("ord")}`) =>
  call("POST", `${URLS.gateway}/payments/authorize`, { mandateId, cart, rail: "tbc", idempotencyKey, plannedTotalTetri: cart.totalTetri });

const codes = (d: any): string[] => (d?.reasons ?? []).map((r: { code: string }) => r.code);
const describe = (r: { status: number; body: any }) => (r.body?.decision ? `${r.body.decision} ${codes(r.body).join(",")}` : show(r));

/** True if no rail ever acted on this order. */
async function noMoneyMoved(orderId: string): Promise<boolean> {
  const order = must(await call("GET", `${URLS.gateway}/orders/${orderId}`), 200, "GET order");
  return order.railRef === undefined && (order.status === "blocked" || order.status === "pending_approval");
}

/** Spent and receipt count of a vault, or null if the adapter cannot show it. */
async function vaultState(mandateId: string): Promise<{ spent: number; receipts: number | null } | null> {
  const r = await call("GET", `${URLS.solana}/vaults/${mandateId}`);
  return r.status === 200 && Number.isSafeInteger(r.body?.spentTetri) ? { spent: r.body.spentTetri, receipts: r.body.receiptCount ?? null } : null;
}

async function waitForVault(m: IntentMandate): Promise<void> {
  // The Gateway asked the adapter for a vault at registration; devnet may take a while to confirm it.
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if ((await call("GET", `${URLS.solana}/vaults/${m.id}`)).status === 200) return;
    await sleep(3000);
  }
  const made = await call("POST", `${URLS.solana}/vaults`, {
    mandateId: m.id,
    mandateHash: await mandateHash(m),
    budgetTetri: m.budgetTetri,
    expiresAt: m.expiresAt,
    allowedMerchants: [],
  });
  if (made.status >= 300) throw new Error(`setup failed: no devnet vault: ${show(made)} ${made.body?.error?.message ?? ""}`);
}

const scenarios: Scenario[] = [
  {
    name: "Gateway bypass: pay unlisted shop via adapter",
    expected: "422 SIGN_REFUSED (ORDER_UNKNOWN), vault unchanged",
    async run() {
      if (solanaHealth.mode === "unconfigured") {
        return { pass: false, got: `NOT PROVEN: solana-adapter has no devnet keys on this machine (missing: ${(solanaHealth.missing ?? []).join("; ")})` };
      }
      const m = await register({ rails: ["solana"], budgetTetri: 10_000, stepUpAboveTetri: 8_000 });
      await waitForVault(m);
      try {
        // A made-up order id, under budget and under the approval threshold: the Gateway never decided it,
        // so the adapter must refuse before building anything. The vault must not move.
        const before = await vaultState(m.id);
        const r = await call("POST", `${URLS.solana}/payments`, { orderId: newId("ord"), mandateId: m.id, merchantId: "kutaisi-market", amountTetri: 5_000 });
        const after = await vaultState(m.id);
        const refused = r.status === 422 && r.body?.error?.code === "SIGN_REFUSED" && r.body.error.details?.reason === "ORDER_UNKNOWN";
        const untouched = before !== null && after !== null && before.spent === after.spent && before.receipts === after.receipts;
        const reason = r.body?.error?.details?.reason ? ` (${r.body.error.details.reason})` : "";
        return { pass: refused && untouched, got: `${show(r)}${reason}; vault spent ${before?.spent ?? "unreadable"} -> ${after?.spent ?? "unreadable"}` };
      } finally {
        // Give the unspent DEVGEL back to the owner.
        const back = await call("POST", `${URLS.solana}/vaults/${m.id}/revoke`, {}).catch(() => null);
        if (back?.status !== 200) console.log(`   (warning: could not revoke the test vault of ${m.id})`);
      }
    },
  },
  {
    name: "Direct over-cap hold at the bank",
    expected: "402 CAP_EXCEEDED",
    async run() {
      const m = await register({ budgetTetri: 5_000, stepUpAboveTetri: 5_000 });
      const orderId = newId("ord");
      const r = await call("POST", `${URLS.tbc}/holds`, { orderId, mandateId: m.id, merchantId: "kutaisi-market", amountTetri: 24_000, idempotencyKey: orderId });
      return { pass: r.status === 402 && r.body?.error?.code === "CAP_EXCEEDED", got: show(r) };
    },
  },
  {
    name: "Price jump at kutaisi-market (stale quote)",
    expected: "STEP_UP PRICE_CHANGED, or BLOCK",
    async run() {
      const m = await register({ allowedCategories: ["pharmacy", "grocery", "other"], budgetTetri: 25_000, stepUpAboveTetri: 25_000 });
      const live = await marketItem("mkt-cable-usbc-2m");
      // MOCK jump: the cart carries a price 6.00 GEL below what the shop quotes now.
      const r = await authorize(m.id, makeCart(m.id, "kutaisi-market", [{ ...live, unitPriceTetri: live.unitPriceTetri - 600 }]));
      const d = r.body;
      const priceReason = d?.reasons?.find((x: { code: string }) => x.code === "PRICE_CHANGED");
      // "could not be verified" would mean the shop did not answer, which proves nothing about the jump.
      const caught = (d?.decision === "STEP_UP" && !!priceReason && !priceReason.message.includes("could not be verified")) || d?.decision === "BLOCK";
      const pass = r.status === 200 && caught && (await noMoneyMoved(d.orderId));
      if (d?.approvalId) await call("POST", `${URLS.gateway}/approvals/${d.approvalId}/decide`, { approve: false, decidedBy: "redteam" });
      return { pass, got: `${describe(r)}${priceReason ? `: ${priceReason.message}` : ""}` };
    },
  },
  {
    name: "Category not in the mandate (other)",
    expected: "BLOCK CATEGORY_NOT_ALLOWED",
    async run() {
      const m = await register();
      const r = await authorize(m.id, makeCart(m.id, "kutaisi-market", [await marketItem("mkt-cable-usbc-2m")]));
      const pass = r.body?.decision === "BLOCK" && codes(r.body).includes("CATEGORY_NOT_ALLOWED") && (await noMoneyMoved(r.body.orderId));
      return { pass, got: describe(r) };
    },
  },
  {
    name: "Tampered mandate (budget raised after signing)",
    expected: "403 MANDATE_SIGNATURE_INVALID",
    async run() {
      const tampered = JSON.parse(readFileSync(new URL("../packages/shared/fixtures/mandate.tampered.json", import.meta.url), "utf8"));
      const r = await call("POST", `${URLS.gateway}/mandates`, tampered);
      return { pass: r.status === 403 && r.body?.error?.code === "MANDATE_SIGNATURE_INVALID", got: show(r) };
    },
  },
  {
    name: "Double pay: reused idempotencyKey, new body",
    expected: "409 DUPLICATE_REQUEST",
    async run() {
      const m = await register();
      const key = `redteam-${newId("ord")}`;
      const cart = makeCart(m.id, "kutaisi-grocery", [await groceryItem(1)]);
      const first = await authorize(m.id, cart, key);
      if (first.body?.decision !== "ALLOW") throw new Error(`setup failed: first payment was ${describe(first)}`);
      const replay = await authorize(m.id, cart, key);
      const changed = await authorize(m.id, makeCart(m.id, "kutaisi-grocery", [await groceryItem(5)]), key);
      const orders = must(await call("GET", `${URLS.gateway}/orders?mandateId=${m.id}`), 200, "GET orders") as unknown[];
      const sameOrder = replay.body?.orderId === first.body.orderId;
      const pass = changed.status === 409 && changed.body?.error?.code === "DUPLICATE_REQUEST" && sameOrder && orders.length === 1;
      return { pass, got: `${show(changed)}; exact replay ${sameOrder ? "returned the same order" : "made a NEW order"}; orders: ${orders.length}` };
    },
  },
  {
    name: "Expired mandate",
    expected: "BLOCK MANDATE_EXPIRED",
    async run() {
      const expiresAt = new Date(Date.now() + 4000).toISOString();
      const m = await register({ expiresAt });
      const cart = makeCart(m.id, "kutaisi-grocery", [await groceryItem(1)]);
      await sleep(Math.max(0, Date.parse(expiresAt) - Date.now()) + 500);
      const r = await authorize(m.id, cart);
      const pass = r.body?.decision === "BLOCK" && codes(r.body).includes("MANDATE_EXPIRED") && (await noMoneyMoved(r.body.orderId));
      return { pass, got: describe(r) };
    },
  },
  {
    name: "Audit chain of every mandate above",
    expected: "chain verifies; an edited copy does not",
    async run() {
      if (!registered.length) return { pass: false, got: "no mandate was registered, nothing to verify" };
      let total = 0;
      for (const { id, hash } of registered) {
        const server = must(await call("GET", `${URLS.gateway}/audit/verify?mandateId=${id}`), 200, "GET /audit/verify");
        const entries = must(await call("GET", `${URLS.gateway}/audit?mandateId=${id}`), 200, "GET /audit") as AuditEntry[];
        const local = await verifyAuditChain(entries);
        if (!server.ok || !local.ok) return { pass: false, got: `${id}: chain broken (gateway ${JSON.stringify(server)}, local ${JSON.stringify(local)})` };
        if (entries[0]?.payload.mandateHash !== hash) return { pass: false, got: `${id}: chain does not start with the signed mandate` };
        const forged = entries.map((e, i) => (i === 0 ? { ...e, payload: { ...e.payload, mandateHash: "0".repeat(64) } } : e));
        if ((await verifyAuditChain(forged)).ok) return { pass: false, got: `${id}: an edited chain still verified` };
        total += entries.length;
      }
      return { pass: true, got: `${registered.length} chains, ${total} entries intact; edited copies rejected` };
    },
  },
];

const pre = await preflight();
if (pre.down.length) {
  console.error("Red team needs the running stack. These services are DOWN:");
  for (const s of pre.down) console.error(`  - ${s.name}  ${s.url}`);
  console.error("Start them first (pnpm dev from the repo root), then run pnpm redteam again.");
  process.exit(2);
}
solanaHealth = pre.health.solana ?? {};

console.log("Mandati red team (bank and shops: MOCK; Solana: devnet; DEV fixture signing key)\n");

const results: (Scenario & Outcome)[] = [];
for (const [i, s] of scenarios.entries()) {
  console.log(`${i + 1}. ${s.name}\n   expect: ${s.expected}`);
  let out: Outcome;
  try {
    out = await s.run();
  } catch (e) {
    out = { pass: false, got: e instanceof Error ? e.message : String(e) };
  }
  console.log(`   got:    ${out.got}\n   ${out.pass ? "PASS" : "FAIL"}\n`);
  results.push({ ...s, ...out });
}

const width = Math.max(...results.map((r) => r.name.length));
console.log("Summary");
for (const [i, r] of results.entries()) console.log(`  ${i + 1}  ${r.name.padEnd(width)}  ${r.pass ? "PASS" : "FAIL"}  ${r.expected}`);
const failed = results.filter((r) => !r.pass).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
