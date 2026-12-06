import { test } from "node:test";
import assert from "node:assert/strict";
import { MND, harness, pharmacyCart, signed } from "./helpers.ts";

const TOKEN = "test-approver-token-123";

/** A registered mandate with one pharmacy payment waiting for approval. */
async function waiting(approverToken?: string) {
  const h = harness(approverToken ? { approverToken } : {});
  assert.equal((await h.req("POST", "/mandates", signed)).status, 201);
  const d = (await h.authorize(pharmacyCart)).body;
  assert.equal(d.decision, "STEP_UP");
  const decide = async (headers: Record<string, string>, id: string = d.approvalId, approve = true) => {
    const res = await h.app.request(`/approvals/${id}/decide`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ approve, decidedBy: "test" }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { h, d, decide };
}

test("with APPROVER_TOKEN: no header 401, wrong header 403, nothing changes and nothing is paid", async () => {
  const { h, d, decide } = await waiting(TOKEN);
  const none = await decide({});
  assert.deepEqual([none.status, none.body.error.code], [401, "APPROVER_TOKEN_REQUIRED"]);
  for (const wrong of ["nope", TOKEN + "x", TOKEN.slice(0, -1)]) {
    const res = await decide({ "x-approver-token": wrong });
    assert.deepEqual([res.status, res.body.error.code], [403, "APPROVER_TOKEN_INVALID"]);
    assert.doesNotMatch(JSON.stringify(res.body), new RegExp(TOKEN));
  }
  // An unknown approval looks the same as a known one to a caller without the token.
  assert.equal((await decide({}, "apr_0000000000000000")).status, 401);
  assert.equal((await h.req("GET", `/approvals/${d.approvalId}`)).body.status, "pending");
  assert.equal(h.calls.pay.length, 0);
  assert.deepEqual((await h.req("GET", `/audit?mandateId=${MND}`)).body.filter((e: { type: string }) => e.type === "approval.decided"), []);

  const ok = await decide({ "x-approver-token": TOKEN });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.order.status, "held");
});

test("with APPROVER_TOKEN: other endpoints stay open", async () => {
  const { h, d } = await waiting(TOKEN);
  assert.equal((await h.req("GET", `/approvals/${d.approvalId}`)).status, 200);
  assert.equal((await h.req("GET", "/health")).status, 200);
  assert.equal((await h.req("POST", `/mandates/${MND}/revoke`, {})).status, 200);
});

test("without APPROVER_TOKEN: unchanged, any caller may decide (a stray header is ignored)", async () => {
  const { decide } = await waiting();
  assert.equal((await decide({ "x-approver-token": "whatever" })).status, 200);
});
