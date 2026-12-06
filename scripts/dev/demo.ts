// Demo driver for the Gateway path. Cross-platform: run with plain Node 22.
//   node scripts/dev/demo.ts <command> [options]
// Commands:
//   health                         which services are up (ports from CLAUDE.md)
//   mandate [--budget 250] [--stepup 80] [--hours 24] [--rails tbc,solana]
//                                  sign + register a fresh mandate (DEV test key, not a real user key)
//   pay <grocery|pharmacy|injected|price-jump> [--rail tbc|solana]
//                                  ask the Gateway to authorize a demo cart for the current mandate
//   press <approve|deny> [--id apr_...]
//                                  press the Telegram button (approver-bot mock mode), last approval by default
//   rail-event <held|captured|released|refunded|failed> [--id ord_...] [--ref hold_...]
//                                  MOCK of K1's callback relay: post a rail event to the Gateway
//   status                         mandate budget, orders, audit chain check
//   audit                          print the audit chain
//   run                            scripted story: mandate -> grocery -> pharmacy (STEP_UP) -> approve -> injected (BLOCK) -> status
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Cart, formatGel, gelToTetri, newId, signMandate, signerFromSeed, utf8 } from "../../packages/shared/src/index.ts";
import type { Cart as CartT, CartItem, Decision, IntentMandate, Order } from "../../packages/shared/src/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");
const STATE_FILE = path.join(here, ".state.json");
// For APPROVER_TOKEN (real environment variables win).
if (existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));
const GATEWAY = process.env.GATEWAY_URL ?? "http://localhost:4000";
const APPROVER = "http://localhost:4600";

const SERVICES: [string, number][] = [
  ["web", 3000], ["gateway", 4000], ["tbc-sim", 4100], ["tbc-adapter", 4150], ["solana-adapter", 4300], ["agent", 4500],
  ["approver-bot", 4600], ["kutaisi-pharmacy", 5001], ["kutaisi-grocery", 5002], ["kutaisi-market", 5003],
];

type State = { mandateId?: string; lastOrderId?: string; lastApprovalId?: string; lastRailRef?: string };
const loadState = (): State => {
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8"));
  } catch {
    return {};
  }
};
const saveState = (patch: State) => writeFileSync(STATE_FILE, JSON.stringify({ ...loadState(), ...patch }, null, 2) + "\n");

const fixture = (name: string) => JSON.parse(readFileSync(path.join(root, "packages", "shared", "fixtures", name), "utf8"));

async function call(method: string, url: string, body?: unknown): Promise<{ status: number; body: any }> {
  const token = process.env.APPROVER_TOKEN?.trim();
  const decides = /\/(approvals\/[^/]+\/decide|dev\/press)$/.test(new URL(url).pathname);
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json", ...(token && decides ? { "x-approver-token": token } : {}) } }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    fail(`cannot reach ${new URL(url).origin}. Is it running? (pnpm dev)`);
  }
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { status: res.status, body: parsed };
}

function fail(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

function requireMandate(): string {
  return loadState().mandateId ?? fail("no mandate yet: run `node scripts/dev/demo.ts mandate` first");
}

// ---------- carts ----------
function rebuild(base: CartT, mandateId: string, patch: Partial<Pick<CartT, "merchantId">> & { items?: CartItem[] } = {}): CartT {
  const items = patch.items ?? base.items;
  return Cart.parse({
    ...base,
    ...patch,
    id: newId("cart"),
    mandateId,
    items,
    totalTetri: items.reduce((s, i) => s + i.lineTotalTetri, 0),
    createdAt: new Date().toISOString(),
  });
}

function demoCart(kind: string, mandateId: string): { cart: CartT; plannedTotalTetri?: number; note: string } {
  const grocery = Cart.parse(fixture("cart.grocery.json"));
  const pharmacy = Cart.parse(fixture("cart.pharmacy.json"));
  switch (kind) {
    case "grocery":
      return { cart: rebuild(grocery, mandateId), note: "59.40 ₾ groceries: expect ALLOW (STEP_UP if shops are not running)" };
    case "pharmacy":
      return { cart: rebuild(pharmacy, mandateId), note: "94.30 ₾ pharmacy: expect STEP_UP (above 80 ₾)" };
    case "injected": {
      const price = gelToTetri("240");
      const items = [{ sku: "mkt-honey-99", name: "თაფლი 1კგ", category: "grocery" as const, quantity: 1, unitPriceTetri: price, lineTotalTetri: price }];
      return { cart: rebuild(grocery, mandateId, { merchantId: "kutaisi-market", items }), note: "hijacked agent pays 240 ₾ to kutaisi-market: expect BLOCK" };
    }
    case "price-jump": {
      const cart = rebuild(grocery, mandateId);
      return { cart, plannedTotalTetri: cart.totalTetri - gelToTetri("12"), note: "total is 12 ₾ above what the plan showed: expect STEP_UP (PRICE_CHANGED)" };
    }
    default:
      fail(`unknown cart "${kind}" (grocery | pharmacy | injected | price-jump)`);
  }
}

// ---------- printing ----------
const ICON: Record<string, string> = { ALLOW: "✅", STEP_UP: "🟡", BLOCK: "⛔" };

function printDecision(d: Decision) {
  console.log(`${ICON[d.decision]} ${d.decision}  ${formatGel(d.amountTetri)}  order ${d.orderId}${d.approvalId ? `  approval ${d.approvalId}` : ""}`);
  for (const r of d.reasons) console.log(`   - ${r.code} (${r.ruleId}): ${r.message}`);
  console.log(`   budget left after this: ${formatGel(d.remainingBudgetTetri)}`);
}

function printOrders(orders: Order[]) {
  if (!orders.length) return console.log("   (no orders)");
  for (const o of orders) {
    console.log(`   ${o.id}  ${o.merchantId.padEnd(17)} ${formatGel(o.amountTetri).padStart(10)}  ${o.rail.padEnd(6)} ${o.decision.padEnd(7)} → ${o.status}${o.railRef ? `  (${o.railRef})` : ""}`);
  }
}

// ---------- commands ----------
async function health() {
  await Promise.all(
    SERVICES.map(async ([name, port]) => {
      const url = name === "web" ? `http://localhost:${port}` : `http://localhost:${port}/health`;
      try {
        // Next.js compiles the page on its first request, which takes far longer than a service /health.
        const res = await fetch(url, { signal: AbortSignal.timeout(name === "web" ? 30_000 : 1500) });
        const body = name === "web" ? {} : ((await res.json().catch(() => ({}))) as { mode?: string });
        return `✓ ${name.padEnd(17)} :${port}${body.mode ? `  (${body.mode})` : ""}`;
      } catch {
        return `✗ ${name.padEnd(17)} :${port}`;
      }
    }),
  ).then((lines) => console.log(lines.join("\n")));
}

async function mandate(opts: { budget: string; stepup: string; hours: string; rails: string }) {
  // DEV ONLY: the public fixture key. A real user signs in the web app with their own key.
  const signer = await signerFromSeed(utf8("mandati-fixture-signer-seed-v1!!"));
  const now = new Date();
  const m: IntentMandate = {
    id: newId("mnd"),
    version: 1,
    principal: { displayName: "ნინო", locale: "ka" },
    agentId: "mandati-agent-v1",
    currency: "GEL",
    budgetTetri: gelToTetri(opts.budget),
    stepUpAboveTetri: gelToTetri(opts.stepup),
    allowedCategories: ["pharmacy", "grocery"],
    rails: opts.rails.split(",").map((r) => r.trim()) as IntentMandate["rails"],
    deliveryCity: "Kutaisi",
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + Number(opts.hours) * 3600_000).toISOString(),
    nonce: newId("mnd").slice(4),
  };
  const res = await call("POST", `${GATEWAY}/mandates`, await signMandate(m, signer));
  if (res.status !== 201) fail(`register failed (${res.status}): ${JSON.stringify(res.body)}`);
  saveState({ mandateId: m.id, lastOrderId: undefined, lastApprovalId: undefined, lastRailRef: undefined });
  console.log(`✓ mandate ${m.id}: ${formatGel(m.budgetTetri)}, approval above ${formatGel(m.stepUpAboveTetri)}, rails ${m.rails.join("+")}, expires ${m.expiresAt}`);
  console.log(`  hash ${res.body.mandateHash}`);
}

async function pay(kind: string, rail: string) {
  const mandateId = requireMandate();
  const { cart, plannedTotalTetri, note } = demoCart(kind, mandateId);
  console.log(`→ ${note}`);
  const res = await call("POST", `${GATEWAY}/payments/authorize`, {
    mandateId,
    cart,
    rail,
    idempotencyKey: `demo-${cart.id}`,
    ...(plannedTotalTetri !== undefined ? { plannedTotalTetri } : {}),
  });
  if (res.status !== 200) fail(`authorize failed (${res.status}): ${JSON.stringify(res.body)}`);
  const d = res.body as Decision;
  printDecision(d);
  const order = (await call("GET", `${GATEWAY}/orders/${d.orderId}`)).body as Order;
  console.log(`   order status: ${order.status}${order.railRef ? ` (${order.railRef})` : ""}`);
  saveState({ lastOrderId: d.orderId, ...(d.approvalId ? { lastApprovalId: d.approvalId } : {}), ...(order.railRef ? { lastRailRef: order.railRef } : {}) });
  return d;
}

async function press(choice: string, id?: string) {
  if (choice !== "approve" && choice !== "deny") fail("press approve | deny");
  const approvalId = id ?? loadState().lastApprovalId ?? fail("no approval to press: run `pay pharmacy` first");
  const approve = choice === "approve";
  const viaBot = await call("POST", `${APPROVER}/dev/press`, { approvalId, approve }).catch(() => null);
  if (viaBot?.status === 200) {
    console.log(`${approve ? "✅" : "❌"} pressed via approver-bot (mock Telegram): ${viaBot.body.outcome}. ${viaBot.body.text}`);
  } else {
    // approver-bot has a real token (so /dev/press is off): decide directly on the Gateway.
    const res = await call("POST", `${GATEWAY}/approvals/${approvalId}/decide`, { approve, decidedBy: "dev-cli" });
    if (res.status !== 200) fail(`decide failed (${res.status}): ${JSON.stringify(res.body)}`);
    console.log(`${approve ? "✅" : "❌"} decided directly on the Gateway: approval ${res.body.approval.status}`);
  }
  const approval = (await call("GET", `${GATEWAY}/approvals/${approvalId}`)).body;
  const order = (await call("GET", `${GATEWAY}/orders/${approval.orderId}`)).body as Order;
  console.log(`   order ${order.id} → ${order.status}${order.railRef ? ` (${order.railRef})` : ""}`);
  saveState({ lastOrderId: order.id, ...(order.railRef ? { lastRailRef: order.railRef } : {}) });
}

async function railEvent(event: string, id?: string, ref?: string) {
  const st = loadState();
  const orderId = id ?? st.lastOrderId ?? fail("no order: run `pay` first");
  const order = (await call("GET", `${GATEWAY}/orders/${orderId}`)).body as Order;
  const res = await call("POST", `${GATEWAY}/rail-events`, {
    orderId,
    rail: order.rail,
    event,
    railRef: ref ?? order.railRef ?? st.lastRailRef ?? `mock_${orderId}`,
    amountTetri: order.amountTetri,
    at: new Date().toISOString(),
    detail: "MOCK event from scripts/dev/demo.ts (stands in for K1 callback relay)",
  });
  if (res.status !== 200) fail(`rail event refused (${res.status}): ${res.body?.error?.message ?? JSON.stringify(res.body)}`);
  console.log(`✓ ${orderId} → ${res.body.order.status}  [MOCK rail event]`);
}

async function status() {
  const mandateId = requireMandate();
  const m = await call("GET", `${GATEWAY}/mandates/${mandateId}`);
  if (m.status !== 200) fail(`mandate ${mandateId}: ${JSON.stringify(m.body)}`);
  const b = m.body;
  console.log(`mandate ${mandateId} (${b.status})`);
  console.log(`   budget ${formatGel(b.signed.mandate.budgetTetri)} | spent ${formatGel(b.spentTetri)} | held ${formatGel(b.heldTetri)} | left ${formatGel(b.remainingBudgetTetri)}`);
  console.log("orders:");
  printOrders((await call("GET", `${GATEWAY}/orders?mandateId=${mandateId}`)).body);
  const v = (await call("GET", `${GATEWAY}/audit/verify?mandateId=${mandateId}`)).body;
  const n = ((await call("GET", `${GATEWAY}/audit?mandateId=${mandateId}`)).body as unknown[]).length;
  console.log(v.ok ? `audit: ✓ ${n} entries, chain intact, starts at this signed mandate` : `audit: ✗ broken at seq ${v.seq}: ${v.reason}`);
}

async function audit() {
  const mandateId = requireMandate();
  const entries = (await call("GET", `${GATEWAY}/audit?mandateId=${mandateId}`)).body as { seq: number; at: string; type: string; refId: string | null; hash: string; payload: object }[];
  for (const e of entries) console.log(`#${String(e.seq).padStart(2)} ${e.at}  ${e.type.padEnd(18)} ${(e.refId ?? "").padEnd(24)} ${e.hash.slice(0, 12)}…  ${JSON.stringify(e.payload)}`);
}

async function run(rail: string) {
  const step = (s: string) => console.log(`\n── ${s}`);
  step("1. Nino signs a mandate: 250 ₾, pharmacy + grocery, approval above 80 ₾");
  await mandate({ budget: "250", stepup: "80", hours: "24", rails: "tbc,solana" });
  step("2. Agent buys groceries");
  const g = await pay("grocery", rail);
  if (g.decision === "STEP_UP") {
    console.log("   (shop price unverifiable, so Nino approves this one too)");
    await press("approve", g.approvalId);
  }
  step("3. Agent buys pharmacy items (needs Nino's approval)");
  const d = await pay("pharmacy", rail);
  if (d.decision === "STEP_UP") {
    step("4. Nino approves in Telegram");
    await press("approve", d.approvalId);
  }
  step("5. Poisoned description hijacks the agent: pay 240 ₾ to kutaisi-market");
  await pay("injected", rail);
  step("6. Result");
  await status();
}

// ---------- main ----------
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    budget: { type: "string", default: "250" },
    stepup: { type: "string", default: "80" },
    hours: { type: "string", default: "24" },
    rails: { type: "string", default: "tbc,solana" },
    rail: { type: "string", default: "tbc" },
    id: { type: "string" },
    ref: { type: "string" },
  },
});
const [cmd, arg] = positionals;

switch (cmd) {
  case "health": await health(); break;
  case "mandate": await mandate(values); break;
  case "pay": await pay(arg ?? fail("pay <grocery|pharmacy|injected|price-jump>"), values.rail); break;
  case "press": await press(arg ?? "approve", values.id); break;
  case "rail-event": await railEvent(arg ?? fail("rail-event <held|captured|released|refunded|failed>"), values.id, values.ref); break;
  case "status": await status(); break;
  case "audit": await audit(); break;
  case "run": await run(values.rail); break;
  default:
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).slice(1, 18).map((l) => l.slice(3)).join("\n"));
    process.exit(cmd ? 1 : 0);
}
