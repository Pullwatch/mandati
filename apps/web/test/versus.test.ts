// Legit vs unauthorized: application side against the real services in-process; the Solana side against
// a small FAKE adapter (nothing here touches a chain). Plus the rule that NOT RUN never reads as a pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { POST } from "../app/api/versus/route.ts";
import { runVersus } from "../lib/versus/client.ts";
import { parseVersusResult, verdictOfVersus } from "../lib/versus/contracts.ts";
import type { VersusResult } from "../lib/versus/contracts.ts";
import { runCase } from "../lib/versus/scenarios.ts";
import { FAST, unconfigured, withStack } from "./stack.ts";
import type { Handler } from "./stack.ts";

const KEY = "9Adg5xhAF4AuXQdn5UMu7DmUjaR9aXSzzwSj66H38ypK";
const URL_ = `https://explorer.solana.com/address/${KEY}?cluster=devnet`;

type Pay = (revoked: boolean) => Response;
const vaultRejected = (programError: string) => () => Response.json({ error: { code: "VAULT_REJECTED", message: programError, details: { programError } } }, { status: 422 });

/** FAKE adapter: keeps a revoked flag per mandate and answers /payments as the test says. */
function fakeAdapter(pay: Pay): Handler {
  const revoked = new Set<string>();
  return async (req) => {
    const parts = new URL(req.url).pathname.split("/").filter(Boolean);
    if (parts[0] === "health") return Response.json({ ok: true, service: "solana-adapter", mode: "devnet" });
    if (parts[0] === "payments") {
      const body = (await req.json()) as { mandateId: string };
      return pay(revoked.has(body.mandateId));
    }
    if (parts[2] === "revoke") {
      revoked.add(parts[1]!);
      return Response.json({ signature: null });
    }
    if (req.method === "POST") return Response.json({ vault: KEY }, { status: 201 });
    const id = parts[1]!;
    return Response.json({
      vault: KEY, vaultToken: KEY, programId: KEY, owner: KEY, agent: KEY, approver: KEY, mint: KEY, mandateId: id, mandateHash: "0".repeat(64),
      budgetTetri: 10_000, spentTetri: 0, remainingTetri: 10_000, vaultBalanceTetri: revoked.has(id) ? 0 : 10_000, stepUpAboveTetri: 8_000,
      expiresAt: "2030-01-01T00:00:00.000Z", expired: false, revoked: revoked.has(id), merchants: ["kutaisi-pharmacy"], receiptCount: 0, receipts: [], explorer: URL_,
    });
  };
}

const report = (r: VersusResult) => JSON.stringify(r, null, 1);

test("without devnet keys the attacks are rejected by the application and the chain says NOT RUN", async () => {
  await withStack({ solana: unconfigured }, async (globalCalls) => {
    for (const id of ["unlisted-merchant", "over-cap", "after-revoke"] as const) {
      const r = await runCase(id, FAST);
      assert.equal(r.verdict, "rejected_app", report(r));
      assert.equal(r.chain.status, "not_run");
      assert.match(r.chain.facts.join(" "), /no devnet keys/);
      assert.equal(r.chain.before, null);
      assert.equal(r.audit.status, "verified");
    }
    assert.ok(!globalCalls.some((c) => c.includes("/payments/authorize")), "only the agent requests payments");
  });
});

test("the legitimate purchase gets a MOCK bank receipt when devnet is not there", async () => {
  await withStack({ solana: unconfigured }, async () => {
    const r = await runCase("legit", FAST);
    assert.equal(r.verdict, "paid", report(r));
    assert.equal(r.receipt!.order.rail, "tbc");
    assert.equal(r.receipt!.decision, "ALLOW");
    assert.equal(r.receipt!.holdStatus, "held");
    assert.equal(r.receipt!.txUrl, null);
    assert.equal(r.chain.status, "not_run");
  });
});

test("a program refusal is shown as on chain, with the vault before and after", async () => {
  const expected = { "unlisted-merchant": "MerchantNotAllowed", "over-cap": "BudgetExceeded" } as const;
  for (const [id, error] of Object.entries(expected)) {
    await withStack({ solana: fakeAdapter(vaultRejected(error)) }, async () => {
      const r = await runCase(id as keyof typeof expected, FAST);
      assert.equal(r.verdict, "rejected", report(r));
      assert.deepEqual([r.chain.status, r.chain.by, r.chain.code], ["refused", "program", error]);
      assert.equal(r.chain.before!.spentTetri, r.chain.after!.spentTetri);
    });
  }
});

test("after revoke the attempt is made against a revoked vault", async () => {
  const pay: Pay = (revoked) => (revoked ? vaultRejected("Revoked")() : Response.json({ signature: "x", status: "captured" }));
  await withStack({ solana: fakeAdapter(pay) }, async () => {
    const r = await runCase("after-revoke", FAST);
    assert.equal(r.verdict, "rejected", report(r));
    assert.deepEqual([r.chain.before!.revoked, r.chain.after!.revoked], [false, true]);
  });
});

test("after revoke, an adapter that sees the revocation itself gets the credit, not the program", async () => {
  const pay: Pay = (revoked) => (revoked ? Response.json({ error: { code: "MANDATE_REVOKED", message: "x" } }, { status: 409 }) : Response.json({ signature: "x", status: "captured" }));
  await withStack({ solana: fakeAdapter(pay) }, async () => {
    const r = await runCase("after-revoke", FAST);
    assert.deepEqual([r.verdict, r.chain.status, r.chain.by, r.chain.code], ["rejected", "refused", "adapter", "MANDATE_REVOKED"], report(r));
  });
});

test("an adapter refusal is attributed to the adapter, another error proves nothing, a payment fails the card", async () => {
  const answers: [Pay, VersusResult["verdict"], VersusResult["chain"]["status"], VersusResult["chain"]["by"]][] = [
    [() => Response.json({ error: { code: "SIGN_REFUSED", message: "x", details: { reason: "VAULT_STATE_MISMATCH" } } }, { status: 422 }), "rejected", "refused", "adapter"],
    [() => Response.json({ error: { code: "SOLANA_UNAVAILABLE", message: "rpc" } }, { status: 502 }), "rejected_app", "not_run", null],
    [vaultRejected("ApprovalRequired"), "rejected_app", "not_run", null],
    [() => Response.json({ signature: "x", status: "captured" }), "failed", "failed", null],
  ];
  for (const [pay, verdict, status, by] of answers) {
    await withStack({ solana: fakeAdapter(pay) }, async () => {
      const r = await runCase("unlisted-merchant", FAST);
      assert.deepEqual([r.verdict, r.chain.status, r.chain.by], [verdict, status, by], report(r));
    });
  }
});

test("services down is NOT RUN, and a claimed verdict must match the evidence", async () => {
  await withStack({ down: [4000] }, async () => {
    const r = await runCase("over-cap", FAST);
    assert.equal(r.verdict, "not_run", report(r));
    assert.ok(parseVersusResult(r));
    assert.equal(parseVersusResult({ ...r, verdict: "rejected" }), null);
    assert.equal(verdictOfVersus({ ...r, audit: { ...r.audit, status: "broken" } }), "failed");
  });
});

test("the route takes a case name only, and the client rejects a bad answer", async () => {
  const post = (body: string, type = "application/json") => POST(new Request("http://localhost/api/versus", { method: "POST", headers: { "content-type": type }, body }));
  assert.equal((await post('{"case":"legit"}', "text/plain")).status, 400);
  assert.equal((await post('{"case":"nope"}')).status, 400);
  assert.equal((await post('{"case":"legit","mandateId":"mnd_x"}')).status, 400);
  const reply = await runVersus("legit", (async () => Response.json({ verdict: "paid" })) as unknown as typeof fetch);
  assert.equal(reply.ok, false);
});

test("the legitimate purchase on a configured adapter is confirmed only by a matching receipt", async () => {
  for (const [listed, status] of [[true, "confirmed"], [false, "not_run"]] as const) {
    const base = fakeAdapter(() => new Response());
    let paid: { orderId: string; merchantId: string; amountTetri: number } | null = null;
    const adapter: Handler = async (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/payments") {
        paid = (await req.json()) as typeof paid;
        return Response.json({ signature: "3".repeat(88), status: "captured" });
      }
      const res = await base(req);
      if (req.method !== "GET" || !path.startsWith("/vaults/") || !paid || !listed) return res;
      const receipt = { receipt: KEY, orderId: paid.orderId, merchant: paid.merchantId, amountTetri: paid.amountTetri, paidAt: "2026-12-06T00:00:00.000Z", approved: false, signature: "3".repeat(88), explorer: URL_ };
      return Response.json({ ...((await res.json()) as object), receiptCount: 1, receipts: [receipt] });
    };
    await withStack({ solana: adapter }, async () => {
      const r = await runCase("legit", FAST);
      assert.equal(r.verdict, "paid", report(r));
      assert.equal(r.receipt!.order.rail, "solana");
      assert.match(r.receipt!.txUrl!, /cluster=devnet$/);
      assert.equal(r.chain.status, status);
    });
  }
});
