// Demo Mode and the real-vs-mock banner: the whole story against the real services in-process (bank,
// shops and approver in their MOCK modes, no Solana), and honest NOT RUN when something is off.
import { test } from "node:test";
import assert from "node:assert/strict";
import { POST as press } from "../app/api/demo/press/route.ts";
import { createClient } from "../lib/api.ts";
import { DEMO_MARKER, afterApproval, allowStep, auditStep, badgeOf, blockedStep, isDemoNote, revokeStep, signStep, skipApproval, stepUpStep } from "../lib/demo.ts";
import type { StepResult } from "../lib/demo.ts";
import { pressForDemo } from "../lib/demoPress.ts";
import { DEFAULT_DRAFT, signDraft } from "../lib/mandate.ts";
import { DEFAULT_SERVICE_URLS, isAllowed, isServiceName } from "../lib/proxy.ts";
import { readStack, statusUrls } from "../lib/status.ts";
import { runCase } from "../lib/versus/scenarios.ts";
import { FAST, unconfigured, withStack } from "./stack.ts";

/** The browser's client, wired like the web proxy: a call outside the allow-list fails the test. */
const browser = () =>
  createClient({
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const [, , service, ...path] = String(input).split("/");
      const target = path.join("/");
      assert.ok(isServiceName(service!) && isAllowed(service, init?.method ?? "GET", target.split("?")[0]!), `not exposed to the web app: ${String(input)}`);
      try {
        return await fetch(`${DEFAULT_SERVICE_URLS[service]}/${target}`, init);
      } catch {
        return Response.json({ error: { code: "SERVICE_DOWN", message: "down" } }, { status: 502 });
      }
    }) as unknown as typeof fetch,
  });

const show = (r: StepResult) => JSON.stringify(r, null, 1);
const OPTS = { pollMs: 20, timeoutMs: 5000 };

test("the three-minute story passes end to end, with the Solana parts NOT RUN", async () => {
  await withStack({ bot: true, solana: unconfigured }, async () => {
    const client = browser();
    const signed = await signStep(client);
    assert.equal(badgeOf(signed.result), "pass", show(signed.result));
    const d = signed.mandate!;
    assert.equal(d.signed.mandate.stepUpAboveTetri, 8000);
    assert.deepEqual(d.signed.mandate.rails, ["tbc"], "no Solana rail without keys");
    assert.ok(isDemoNote(d.signed.mandate.note));

    const allowed = await allowStep(client, d, OPTS);
    assert.equal(badgeOf(allowed), "pass", show(allowed));

    const asked = await stepUpStep(client, d, OPTS);
    assert.equal(badgeOf(asked), "waiting", show(asked));
    assert.ok(asked.waiting!.amountTetri > 8000);
    assert.equal(await afterApproval(client, asked), asked, "still waiting");
    assert.equal(badgeOf(skipApproval(asked, "x")), "partial");

    const pressed = await press(new Request("http://localhost/api/demo/press", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalId: asked.waiting!.approvalId, approve: true }) }));
    assert.equal(pressed.status, 200, await pressed.clone().text());
    const approved = await afterApproval(client, asked);
    assert.equal(badgeOf(approved), "pass", show(approved));

    const blocked = await blockedStep(async () => ({ ok: true, result: await runCase("over-cap", FAST) }));
    assert.equal(badgeOf(blocked.result), "partial", show(blocked.result));
    assert.deepEqual(blocked.result.checks.map((c) => c.status), ["pass", "not_run"]);

    const revoked = await revokeStep(client, d, OPTS);
    assert.deepEqual(revoked.checks.map((c) => c.status), ["pass", "pass", "not_run"], show(revoked));

    const audit = await auditStep(client, d);
    assert.equal(badgeOf(audit), "pass", show(audit));
  });
});

test("with the services off every step says NOT RUN, never PASS", async () => {
  await withStack({ down: [4000, 4500] }, async () => {
    const client = browser();
    const signed = await signStep(client);
    assert.equal(signed.mandate, null);
    assert.equal(badgeOf(signed.result), "not_run", show(signed.result));
    const d = { signed: await signDraft(DEFAULT_DRAFT), hash: "0".repeat(64) };
    for (const result of [await allowStep(client, d, OPTS), await stepUpStep(client, d, OPTS), await revokeStep(client, d, OPTS), await auditStep(client, d)]) {
      assert.equal(badgeOf(result), "not_run", show(result));
    }
  });
  const none = await blockedStep(async () => ({ ok: false, detail: "no answer" }));
  assert.equal(badgeOf(none.result), "not_run");
});

test("the mock button works only for Demo Mode mandates and only while the bot is a mock", async () => {
  await withStack({ bot: true }, async () => {
    const client = browser();
    const signed = await signDraft({ ...DEFAULT_DRAFT, rails: ["tbc"], note: "ჩემი მანდატი" });
    await client.registerMandate(signed);
    const d = { signed, hash: "" };
    const asked = await stepUpStep(client, d, OPTS);
    const body = { approvalId: asked.waiting!.approvalId, approve: true };
    const refused = await pressForDemo(body);
    assert.equal(refused.status, 403, JSON.stringify(refused));
    assert.equal((await client.getApproval(body.approvalId)).status, "pending", "nothing was decided");

    const telegram = (async (input: string | URL | Request, init?: RequestInit) =>
      new URL(String(input)).port === "4600" ? Response.json({ ok: true, service: "approver-bot", mode: "telegram" }) : fetch(input, init)) as typeof fetch;
    assert.equal((await pressForDemo(body, statusUrls({}), telegram)).status, 409);
  });
  assert.equal(isDemoNote(DEMO_MARKER), false, "the marker alone, typed anywhere, is not enough");
  const bad = await press(new Request("http://localhost/api/demo/press", { method: "POST", body: "{}" }));
  assert.equal(bad.status, 400);
});

test("with APPROVER_TOKEN the demo button sends it from the server and never hands it out", async () => {
  const TOKEN = "test-approver-token-123456";
  const previous = process.env.APPROVER_TOKEN;
  try {
    await withStack({ bot: true, approverToken: TOKEN }, async () => {
      const client = browser();
      const d = (await signStep(client)).mandate!;
      const asked = await stepUpStep(client, d, OPTS);
      const body = { approvalId: asked.waiting!.approvalId, approve: true };
      const request = () => new Request("http://localhost/api/demo/press", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

      delete process.env.APPROVER_TOKEN;
      const without = await press(request());
      assert.equal(without.status, 502);
      assert.match(await without.text(), /PRESS_FAILED.*401/);
      assert.equal((await client.getApproval(body.approvalId)).status, "pending");

      process.env.APPROVER_TOKEN = TOKEN;
      const withIt = await press(request());
      const text = await withIt.text();
      assert.equal(withIt.status, 200, text);
      assert.ok(!text.includes(TOKEN) && ![...withIt.headers.values()].some((v) => v.includes(TOKEN)));
      assert.equal(badgeOf(await afterApproval(client, asked)), "pass");
    });
  } finally {
    if (previous === undefined) delete process.env.APPROVER_TOKEN;
    else process.env.APPROVER_TOKEN = previous;
  }
});

test("the banner reports exactly what each service says about itself", async () => {
  await withStack({ bot: true, solana: unconfigured }, async () => {
    const states = Object.fromEntries((await readStack(statusUrls({}))).parts.map((p) => [p.id, p.state]));
    assert.deepEqual(states, { gateway: "real", agent: "real", bank: "mock", shops: "mock", approver: "mock", solana: "down" });
  });
  await withStack({ down: [4000, 5002] }, async () => {
    const stack = await readStack(statusUrls({}));
    const of = (id: string) => stack.parts.find((p) => p.id === id)!;
    assert.equal(of("gateway").state, "down");
    assert.equal(of("shops").note.en, "2 of 3 answering");
    assert.equal(of("solana").state, "down");
  });
  const garbage = (async () => new Response("<html>")) as unknown as typeof fetch;
  assert.ok((await readStack(statusUrls({}), garbage)).parts.every((p) => p.state === "down"), "an unreadable answer is never real");
});
