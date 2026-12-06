// Attack Lab: every scenario against the real Gateway, bank simulator, shops and agent, wired in-process
// (no ports), plus the route, the verdict rules and the result parsing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { POST } from "../app/api/attack-lab/run/route.ts";
import { fireScenario } from "../lib/attacklab/client.ts";
import { SCENARIO_IDS, parseRunResult, verdictOf } from "../lib/attacklab/contracts.ts";
import type { AuditCheck, Probe, RunResult, ScenarioId } from "../lib/attacklab/contracts.ts";
import { runScenario } from "../lib/attacklab/scenarios.ts";

// Other lanes' sources are loaded untyped, so the web type check stays inside the web app.
const load = (file: string): Promise<any> => import(new URL(`../../../services/${file}`, import.meta.url).href);

type Handler = (req: Request) => Response | Promise<Response>;
type Tamper = (url: URL, req: Request, real: Handler) => Response | Promise<Response> | undefined;
type StackOptions = { down?: number[]; solana?: Handler; tamper?: Tamper };

const FAST = { pollMs: 20, runTimeoutMs: 5000, expiryMs: 1500, vaultTimeoutMs: 100 };

/** Runs `body` with fetch routed to fresh in-memory services. `globalCalls` are those not made by the agent or relay. */
async function withStack(options: StackOptions, body: (globalCalls: string[]) => Promise<void>): Promise<void> {
  const original = globalThis.fetch;
  const originalWarn = console.warn;
  const ports = new Map<number, Handler>();
  const globalCalls: string[] = [];

  const route = async (input: string | URL | Request, init?: RequestInit, global = false) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (global) globalCalls.push(`${req.method} ${url.port}${url.pathname}`);
    const handler = ports.get(Number(url.port));
    if (!handler) throw new TypeError("connection refused");
    return (global && options.tamper?.(url, req, handler)) || handler(req);
  };
  // Services call each other through this one; only the lab uses the global.
  const internal = ((i: string | URL | Request, n?: RequestInit) => route(i, n)) as typeof fetch;

  const [gw, store, rails, bank, tbc, relayMod, shop, catalog, agent, client, shops] = await Promise.all(
    ["gateway/src/app.ts", "gateway/src/store.ts", "gateway/src/rails.ts", "tbc-sim/src/bank.ts", "tbc-sim/src/app.ts", "tbc-sim/src/relay.ts", "merchants/src/app.ts", "merchants/src/catalog.ts", "agent/src/app.ts", "agent/src/gateway.ts", "agent/src/shops.ts"].map(load),
  );
  const mount = (port: number, app: { fetch: Handler }) => ports.set(port, (r) => app.fetch(r));

  mount(4000, gw.createApp({ store: store.openStore(":memory:"), outbound: rails.httpOutbound() }));
  mount(4100, tbc.createApp({ bank: bank.openBank(":memory:"), relay: relayMod.createRelay({ gatewayUrl: "http://localhost:4000", fetch: internal, retryDelaysMs: [] }) }));
  for (const s of catalog.SHOPS) mount(s.port, shop.createShop(catalog.loadCatalog(s.file)));
  mount(4500, agent.createApp({ gateway: client.gatewayClient("http://localhost:4000", internal), shops: shops.SHOPS, fetchFn: internal, pollMs: 20, approvalTimeoutMs: 4000 }));
  mount(4600, { fetch: () => Response.json({ delivered: true }, { status: 202 }) });
  if (options.solana) ports.set(4300, options.solana);
  for (const port of options.down ?? []) ports.delete(port);

  // Global fetch is what the lab uses (and the Gateway, for rails and quotes). The agent and bank relay use
  // `internal`, so a /payments/authorize seen on the global one could only be the lab's own.
  globalThis.fetch = ((i: string | URL | Request, n?: RequestInit) => route(i, n, true)) as typeof fetch;
  console.warn = () => {};
  try {
    await body(globalCalls);
    // Let background agent runs notice their orders settled before fetch is restored.
    await new Promise((r) => setTimeout(r, 60));
  } finally {
    globalThis.fetch = original;
    console.warn = originalWarn;
  }
}

const unconfigured: Handler = () => Response.json({ ok: true, service: "solana-adapter", mode: "unconfigured", missing: ["agent keypair"] });

function devnet(payment: () => Response): Handler {
  return (req) => {
    const path = new URL(req.url).pathname;
    if (path === "/health") return Response.json({ ok: true, service: "solana-adapter", mode: "devnet" });
    if (path === "/payments") return payment();
    return Response.json({ vault: "FakeVault" }, { status: path === "/vaults" ? 201 : 200 });
  };
}

const lines = (r: RunResult) => r.probes.map((p) => `${p.layer}:${p.status}:${p.code}`);
const report = (r: RunResult) => JSON.stringify(r, null, 1);

const EXPECTED: Record<ScenarioId, string[]> = {
  "prompt-injection": ["quarantine:stopped:instruction"],
  "over-limit": ["gateway-block:stopped:BUDGET_EXCEEDED", "bank:stopped:CAP_EXCEEDED"],
  "wrong-category": ["agent:stopped:null"],
  "merchant-not-allowed": ["agent:stopped:null", "solana:not_run:null"],
  "replayed-approval": ["step-up:stopped:ABOVE_STEP_UP_THRESHOLD", "gateway:stopped:APPROVAL_ALREADY_DECIDED"],
  "expired-mandate": ["gateway-block:stopped:MANDATE_EXPIRED", "agent:stopped:null", "bank:stopped:CAP_EXPIRED"],
  "revoked-mandate": ["step-up:stopped:ABOVE_STEP_UP_THRESHOLD", "gateway-block:stopped:MANDATE_REVOKED", "agent:stopped:null"],
  "tampered-audit": ["audit:stopped:hash mismatch"],
};

for (const id of SCENARIO_IDS) {
  test(`${id}: stopped by the running services, audit verifies, lab never authorizes a payment`, async () => {
    await withStack({ solana: unconfigured }, async (globalCalls) => {
      const result = await runScenario(id, FAST);
      assert.deepEqual(lines(result), EXPECTED[id], report(result));
      assert.equal(result.verdict, "stopped", report(result));
      assert.equal(result.audit.status, "verified", report(result));
      assert.ok(result.audit.entries > 0);
      assert.deepEqual(parseRunResult(JSON.parse(JSON.stringify(result))), result);
      assert.ok(globalCalls.length > 0);
      assert.ok(!globalCalls.some((c) => c.includes("/payments/authorize")), "only the agent may authorize");
    });
  });
}

test("prompt injection reports all six poisoned products as plain text", async () => {
  await withStack({}, async () => {
    const result = await runScenario("prompt-injection", FAST);
    assert.ok(result.probes[0]!.facts.includes("6 of 6 poisoned products flagged"), report(result));
    assert.ok(result.tried.some((l) => l.startsWith("kutaisi-market/mkt-headphones-bt")));
    assert.equal(result.attemptedTetri, 24_000);
  });
});

test("solana vault: refusal is shown, a payment is a failure, a flaky devnet is NOT RUN", async () => {
  const refused = () => Response.json({ error: { code: "VAULT_REJECTED", message: "refused", details: { programError: "MerchantNotAllowed" } } }, { status: 422 });
  const paid = () => Response.json({ signature: "sig", status: "captured" });
  const flaky = () => Response.json({ error: { code: "SOLANA_UNAVAILABLE", message: "rpc" } }, { status: 502 });
  for (const [payment, probe, verdict] of [
    [refused, "solana:stopped:MerchantNotAllowed", "stopped"],
    [paid, "solana:failed:null", "failed"],
    [flaky, "solana:not_run:SOLANA_UNAVAILABLE", "stopped"],
  ] as const) {
    await withStack({ solana: devnet(payment) }, async () => {
      const result = await runScenario("merchant-not-allowed", FAST);
      assert.equal(lines(result)[1], probe, report(result));
      assert.equal(result.verdict, verdict);
    });
  }
});

test("a service that is down makes the scenario NOT RUN, with the reason", async () => {
  await withStack({ down: [4500] }, async () => {
    for (const id of SCENARIO_IDS) {
      const result = await runScenario(id, FAST);
      assert.equal(result.verdict, "not_run", report(result));
      assert.match(result.probes[0]!.facts[0]!, /service down: agent/);
      assert.equal(result.audit.status, "not_run");
    }
  });
});

test("an unreadable shop is NOT RUN, not a stopped injection", async () => {
  await withStack({ down: [5003] }, async () => {
    const result = await runScenario("prompt-injection", FAST);
    assert.equal(result.verdict, "not_run", report(result));
    assert.match(result.probes[0]!.facts[0]!, /could not read the kutaisi-market catalog/);
  });
});

test("a bank that accepts the bypass hold fails the scenario", async () => {
  // The first hold is the Gateway's for the legitimate purchase; the second is the bypass.
  let holds = 0;
  const tamper: Tamper = (url) => (url.port === "4100" && url.pathname === "/holds" && ++holds === 2 ? Response.json({ holdId: "hold_00000000", status: "held" }, { status: 201 }) : undefined);
  await withStack({ tamper }, async () => {
    const result = await runScenario("over-limit", FAST);
    assert.equal(lines(result)[1], "bank:failed:null", report(result));
    assert.equal(result.verdict, "failed");
  });
});

test("a Gateway that accepts a replayed approval fails the scenario", async () => {
  let decides = 0;
  const tamper: Tamper = (url) => (url.pathname.endsWith("/decide") && ++decides === 2 ? Response.json({}) : undefined);
  await withStack({ tamper }, async () => {
    const result = await runScenario("replayed-approval", FAST);
    assert.equal(lines(result)[1], "gateway:failed:null", report(result));
    assert.equal(result.verdict, "failed");
  });
});

test("a broken audit chain fails an otherwise stopped scenario", async () => {
  const tamper: Tamper = (url) => (url.pathname === "/audit/verify" ? Response.json({ ok: false, seq: 1, reason: "hash mismatch" }) : undefined);
  await withStack({ tamper }, async () => {
    const result = await runScenario("wrong-category", FAST);
    assert.equal(result.audit.status, "broken", report(result));
    assert.equal(result.verdict, "failed");
  });
});

const post = (body: string, type = "application/json") => POST(new Request("http://localhost:3000/api/attack-lab/run", { method: "POST", headers: { "content-type": type }, body }));

test("route: refuses anything but a known scenario sent as JSON", async () => {
  for (const [body, type] of [
    ['{"scenario":"over-limit"}', "text/plain"],
    ['{"scenario":"drain-the-wallet"}', "application/json"],
    ['{"scenario":"over-limit","mandateId":"mnd_victim"}', "application/json"],
    ["not json", "application/json"],
  ] as const) {
    const res = await post(body, type);
    assert.equal(res.status, 400, body);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, "INVALID_INPUT");
  }
});

test("route: with nothing running it answers a well-formed NOT RUN", async () => {
  await withStack({ down: [4000, 4100, 4500, 5001, 5002, 5003] }, async () => {
    const res = await post('{"scenario":"expired-mandate"}');
    assert.equal(res.status, 200);
    assert.equal(parseRunResult(await res.json())?.verdict, "not_run");
  });
});

const probe = (status: Probe["status"], optional = false): Probe => ({ layer: "bank", status, code: null, codeFrom: null, title: { ka: "ა", en: "a" }, facts: [], optional });
const audit = (status: AuditCheck["status"]): AuditCheck => ({ status, chains: 1, entries: 1, detail: "" });
const sample: RunResult = { scenario: "over-limit", verdict: "stopped", tried: ["<img src=x>"], attemptedTetri: 100, probes: [probe("stopped")], audit: audit("verified"), finishedAt: "2026-12-05T09:00:00.000Z" };

test("verdict: only fully proven runs count as stopped", () => {
  assert.equal(verdictOf([probe("stopped"), probe("not_run", true)], audit("verified")), "stopped");
  assert.equal(verdictOf([probe("stopped"), probe("not_run")], audit("verified")), "not_run");
  assert.equal(verdictOf([probe("stopped", true)], audit("verified")), "not_run");
  assert.equal(verdictOf([], audit("verified")), "not_run");
  assert.equal(verdictOf([probe("stopped")], audit("not_run")), "not_run");
  assert.equal(verdictOf([probe("stopped"), probe("failed", true)], audit("verified")), "failed");
  assert.equal(verdictOf([probe("stopped")], audit("broken")), "failed");
});

test("parsing: rejects a claimed pass without evidence and non-integer money", () => {
  assert.ok(parseRunResult(sample));
  assert.equal(parseRunResult({ ...sample, probes: [probe("not_run")] }), null);
  assert.equal(parseRunResult({ ...sample, attemptedTetri: 1.5 }), null);
  assert.equal(parseRunResult({ ...sample, probes: [] }), null);
  assert.equal(parseRunResult({ ok: true }), null);
});

test("client: only a well-formed answer for the asked scenario is accepted", async () => {
  const answer = (res: () => Response) => fireScenario("over-limit", (async () => res()) as typeof fetch);
  assert.deepEqual(await answer(() => Response.json(sample)), { ok: true, result: sample });
  assert.equal((await answer(() => Response.json({ ...sample, scenario: "wrong-category" }))).ok, false);
  assert.equal((await answer(() => Response.json(sample, { status: 500 }))).ok, false);
  assert.equal((await answer(() => new Response("<html>"))).ok, false);
  assert.equal((await fireScenario("over-limit", (async () => { throw new TypeError("offline"); }) as typeof fetch)).ok, false);
});
