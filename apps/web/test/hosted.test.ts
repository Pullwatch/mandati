// Hosted demo mode: routing with and without the flag, and the recorded-data network answers what the phone loaders parse.
import { test } from "node:test";
import assert from "node:assert/strict";
import mandateFixture from "@mandati/shared/fixtures/mandate.signed.json" with { type: "json" };
import { createClient } from "../lib/api.ts";
import { DEMO_MANDATE_ID, decideDemoApproval, demoFetch, isHostedDemo, resetHostedDemo } from "../lib/hostedDemo.ts";
import { hostedRedirects } from "../lib/hostedRoutes.ts";
import { parseRunResult } from "../lib/attacklab/contracts.ts";
import { parseVersusResult } from "../lib/versus/contracts.ts";
import { CASE_IDS } from "../lib/versus/contracts.ts";
import { SCENARIO_IDS } from "../lib/attacklab/contracts.ts";
import { loadApprovals } from "../app/control/phone/approvals.ts";
import { loadAudit, verifyAudit } from "../app/control/phone/audit.ts";
import { loadVault } from "../app/control/phone/vault.ts";
import { revokeMandate } from "../app/control/phone/revoke.ts";
import { loadWallet } from "../app/control/phone/live.ts";
import { moreItems } from "../app/control/phone/nav.ts";

test("flag off: no redirects, behavior as today", () => {
  assert.equal(isHostedDemo({}), false);
  assert.equal(isHostedDemo({ NEXT_PUBLIC_HOSTED_DEMO: "0" }), false);
  assert.deepEqual(hostedRedirects(false), []);
  assert.ok(moreItems(false).includes("demoPanel"));
});

test("flag on: desktop app is the default, only the live /demo panel goes to the notice", () => {
  assert.equal(isHostedDemo({ NEXT_PUBLIC_HOSTED_DEMO: "1" }), true);
  const r = hostedRedirects(true);
  assert.deepEqual(r, [{ source: "/demo", destination: "/local-stack", permanent: false }]);
  for (const page of ["/", "/shop", "/orders", "/proof", "/attack-lab", "/versus", "/control/phone"]) assert.ok(r.every((x) => x.source !== page), page);
  assert.ok(!moreItems(true).includes("demoPanel"));
});

function client(at: () => number) {
  return createClient({ fetch: ((u: string, i?: RequestInit) => demoFetch(u, i, at())) as unknown as typeof fetch });
}

test("demo run: step-up waits, approve holds, audit chain verifies, vault matches, revoke works", async () => {
  resetHostedDemo();
  let now = Date.now();
  const c = client(() => now);
  const wallet = await loadWallet(c, DEMO_MANDATE_ID);
  assert.equal(wallet.state, "ok");
  const { runId } = await c.startRun(DEMO_MANDATE_ID, "paracetamol and bread");
  assert.equal((await c.getRun(runId)).status, "planning");
  now += 3000;
  const run = await c.getRun(runId);
  assert.equal(run.status, "awaiting_approval");
  assert.deepEqual(run.orders.map((o) => o.decision).sort(), ["ALLOW", "STEP_UP"]);
  const pending = await loadApprovals(c, DEMO_MANDATE_ID);
  assert.ok(pending.state === "ok" && pending.data[0]?.status === "pending");
  assert.ok(pending.state === "ok" && decideDemoApproval(pending.data[0]!.id, true));
  const done = await c.getRun(runId);
  assert.equal(done.status, "done");
  assert.ok(done.orders.every((o) => o.status === "held"));
  const audit = await loadAudit(c, DEMO_MANDATE_ID);
  assert.ok(audit.state === "ok");
  const v = await verifyAudit(c, DEMO_MANDATE_ID, audit.state === "ok" ? audit.data.entries : []);
  assert.equal(v.state, "done");
  assert.ok(v.state === "done" && v.gateway.ok && v.local !== "unavailable" && v.local.ok);
  const vault = await loadVault(c, DEMO_MANDATE_ID, { fetch: ((u: string, i?: RequestInit) => demoFetch(u, i, now)) as unknown as typeof fetch });
  assert.ok(vault.state === "ok" && vault.data.vault !== null && vault.data.hashCheck === "match");
  const rev = await revokeMandate(c, DEMO_MANDATE_ID, { fetch: ((u: string, i?: RequestInit) => demoFetch(u, i, now)) as unknown as typeof fetch });
  assert.ok(rev.state === "done" && rev.vault === "revoked");
  assert.equal((await c.getMandate(DEMO_MANDATE_ID)).status, "revoked");
});

test("attack lab and versus answers pass their contracts", async () => {
  for (const scenario of SCENARIO_IDS) {
    const res = await demoFetch("/api/attack-lab/run", { method: "POST", body: JSON.stringify({ scenario }) });
    assert.ok(parseRunResult(await res.json()), scenario);
  }
  for (const id of CASE_IDS) {
    const res = await demoFetch("/api/versus", { method: "POST", body: JSON.stringify({ case: id }) });
    assert.ok(parseVersusResult(await res.json()), id);
  }
});

test("desktop flow on the fake layer: register own mandate, run, approve, audit, shop catalog, revoke", async () => {
  resetHostedDemo();
  let now = Date.now();
  const c = client(() => now);
  const signed = { ...mandateFixture, mandate: { ...mandateFixture.mandate, id: "mnd_desktopdemo2026x", createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 7 * 86_400_000).toISOString() } };
  const reg = await c.registerMandate(signed as never);
  assert.equal(reg.mandateId, "mnd_desktopdemo2026x");
  assert.equal((await c.getMandate(reg.mandateId)).status, "active");
  const { runId } = await c.startRun(reg.mandateId, "paracetamol and bread");
  now += 3000;
  const run = await c.getRun(runId);
  assert.equal(run.mandateId, reg.mandateId);
  const step = run.orders.find((o) => o.decision === "STEP_UP")!;
  assert.ok(step.approvalId && decideDemoApproval(step.approvalId, true));
  assert.equal((await c.getRun(runId)).status, "done");
  assert.equal((await c.listOrders(reg.mandateId)).length, 2);
  assert.equal((await c.listOrders(DEMO_MANDATE_ID)).length, 0); // the phone's mandate is separate
  const log = await c.listAudit(reg.mandateId);
  assert.equal(log[0]?.type, "mandate.registered");
  assert.deepEqual(await c.verifyAudit(reg.mandateId), { ok: true });
  for (const shop of ["shop-pharmacy", "shop-grocery", "shop-market"]) {
    const res = await demoFetch(`/api/${shop}/catalog`);
    assert.ok(res.ok && Array.isArray(await res.json()), shop);
  }
  assert.equal((await demoFetch(`/api/solana/vaults/${reg.mandateId}`)).status, 404); // no placeholder vault for a desktop mandate
  assert.equal((await demoFetch(`/api/solana/vaults/${DEMO_MANDATE_ID}`)).status, 200);
  await c.revokeMandate(reg.mandateId);
  assert.equal((await c.getMandate(reg.mandateId)).status, "revoked");
  await assert.rejects(c.startRun(reg.mandateId, "bread"));
});
