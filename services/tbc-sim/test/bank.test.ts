import { test } from "node:test";
import assert from "node:assert/strict";
import { openBank } from "../src/bank.ts";
import type { BankEvent } from "../src/bank.ts";
import { createApp } from "../src/app.ts";

const MND = "mnd_0123456789abcdef";
const UNKNOWN_MND = "mnd_fedcba9876543210";
const MERCHANT = "shop-tbilisi";
const CAP_EXPIRES = "2026-12-06T00:00:00.000Z";

let seq = 0;
let keySeq = 0;
const orderId = () => `ord_${(++seq).toString(16).padStart(8, "0")}`;
const idemKey = () => `idem-${(++keySeq).toString(36).padStart(8, "0")}`;

function harness(start = "2026-12-05T10:00:00.000Z") {
  const state = { clock: new Date(start) };
  const bank = openBank(":memory:", () => state.clock);
  const sent: BankEvent[] = [];
  const app = createApp({ bank, relay: { send: (e) => void sent.push(e) } });

  const req = async (method: string, path: string, body?: unknown) => {
    const init: RequestInit =
      method === "GET"
        ? {}
        : {
            method,
            body: typeof body === "string" ? body : JSON.stringify(body ?? {}),
            headers: { "content-type": "application/json" },
          };
    const res = await app.request(path, init);
    return { status: res.status, body: (await res.json()) as any };
  };

  const setCap = (extra: Record<string, unknown> = {}) =>
    req("POST", "/caps", { mandateId: MND, capTetri: 10_000, expiresAt: CAP_EXPIRES, ...extra });

  const hold = (extra: Record<string, unknown> = {}) =>
    req("POST", "/holds", {
      orderId: orderId(),
      mandateId: MND,
      merchantId: MERCHANT,
      amountTetri: 1_000,
      idempotencyKey: idemKey(),
      ...extra,
    });

  return { state, bank, app, sent, req, setCap, hold };
}

test("caps: set, idempotent replay, no raising, expiry in the past", async () => {
  const h = harness();

  const first = await h.setCap();
  assert.equal(first.status, 201);
  assert.deepEqual(first.body, { mandateId: MND, capTetri: 10_000, usedTetri: 0 });

  const replay = await h.setCap();
  assert.equal(replay.status, 201);
  assert.deepEqual(replay.body, first.body);

  const raised = await h.setCap({ capTetri: 20_000 });
  assert.equal(raised.status, 409);
  assert.equal(raised.body.error.code, "CAP_EXISTS");

  const past = await h.setCap({ mandateId: UNKNOWN_MND, expiresAt: "2026-12-05T09:00:00.000Z" });
  assert.equal(past.status, 400);
  assert.equal(past.body.error.code, "CAP_EXPIRED");
});

test("holds: within cap, over cap, unknown cap, expired cap", async () => {
  const h = harness();
  await h.setCap();

  const ok = await h.hold({ amountTetri: 4_000 });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.status, "held");
  assert.match(ok.body.holdId, /^hold_/);

  const over = await h.hold({ amountTetri: 7_000 });
  assert.equal(over.status, 402);
  assert.equal(over.body.error.code, "CAP_EXCEEDED");

  const unknown = await h.hold({ mandateId: UNKNOWN_MND });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error.code, "CAP_NOT_FOUND");

  const expired = harness();
  await expired.req("POST", "/caps", { mandateId: MND, capTetri: 10_000, expiresAt: "2026-12-05T11:00:00.000Z" });
  expired.state.clock = new Date("2026-12-05T12:00:00.000Z");
  const late = await expired.hold();
  assert.equal(late.status, 402);
  assert.equal(late.body.error.code, "CAP_EXPIRED");
});

test("holds: idempotent replay returns the same hold and sends no second event", async () => {
  const h = harness();
  await h.setCap();
  const body = {
    orderId: orderId(),
    mandateId: MND,
    merchantId: MERCHANT,
    amountTetri: 2_500,
    idempotencyKey: "idem-replay-0001",
  };

  const first = await h.req("POST", "/holds", body);
  assert.equal(first.status, 201);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0]!.event, "held");

  const again = await h.req("POST", "/holds", body);
  assert.equal(again.status, 201);
  assert.equal(again.body.holdId, first.body.holdId);
  assert.equal(h.sent.length, 1, "a replay reports nothing new");

  const changed = await h.req("POST", "/holds", { ...body, amountTetri: 2_600 });
  assert.equal(changed.status, 409);
  assert.equal(changed.body.error.code, "DUPLICATE_REQUEST");
});

test("GET /holds/:holdId returns the public shape, else HOLD_NOT_FOUND", async () => {
  const h = harness();
  await h.setCap();
  const held = await h.hold({ amountTetri: 3_000 });

  const got = await h.req("GET", `/holds/${held.body.holdId}`);
  assert.equal(got.status, 200);
  assert.deepEqual(got.body, {
    holdId: held.body.holdId,
    orderId: h.sent[0]!.orderId,
    mandateId: MND,
    amountTetri: 3_000,
    status: "held",
  });

  const missing = await h.req("GET", "/holds/hold_doesnotexist");
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, "HOLD_NOT_FOUND");
});

test("capture: partial capture frees the remainder; over-capture refused", async () => {
  const h = harness();
  await h.setCap();
  const held = await h.hold({ amountTetri: 6_000 });

  const captured = await h.req("POST", `/holds/${held.body.holdId}/capture`, { amountTetri: 4_000 });
  assert.equal(captured.status, 200);
  assert.deepEqual(captured.body, { holdId: held.body.holdId, status: "captured" });
  assert.equal(h.bank.usedTetri(MND), 4_000, "uncaptured 2000 is freed");

  const refill = await h.hold({ amountTetri: 6_000 });
  assert.equal(refill.status, 201);
  const noRoom = await h.hold({ amountTetri: 1 });
  assert.equal(noRoom.status, 402);

  const over = harness();
  await over.setCap();
  const h2 = await over.hold({ amountTetri: 6_000 });
  const tooMuch = await over.req("POST", `/holds/${h2.body.holdId}/capture`, { amountTetri: 6_001 });
  assert.equal(tooMuch.status, 409);
  assert.equal(tooMuch.body.error.code, "CAPTURE_EXCEEDS_HOLD");
});

test("release frees the cap again", async () => {
  const h = harness();
  await h.setCap({ capTetri: 5_000 });
  const held = await h.hold({ amountTetri: 5_000 });

  const released = await h.req("POST", `/holds/${held.body.holdId}/release`, {});
  assert.equal(released.status, 200);
  assert.deepEqual(released.body, { holdId: held.body.holdId, status: "released" });
  assert.equal(h.bank.usedTetri(MND), 0);

  const again = await h.hold({ amountTetri: 5_000 });
  assert.equal(again.status, 201);
});

test("refunds: partial then full; event only on the full refund; over-refund refused", async () => {
  const h = harness();
  await h.setCap();
  const held = await h.hold({ amountTetri: 5_000 });
  await h.req("POST", `/holds/${held.body.holdId}/capture`, { amountTetri: 5_000 });
  assert.equal(h.sent.length, 2, "held + captured");

  const over = await h.req("POST", "/refunds", { holdId: held.body.holdId, amountTetri: 6_000, reason: "too much" });
  assert.equal(over.status, 409);
  assert.equal(over.body.error.code, "REFUND_EXCEEDS_CAPTURE");

  const part = await h.req("POST", "/refunds", { holdId: held.body.holdId, amountTetri: 2_000, reason: "damaged item" });
  assert.equal(part.status, 201);
  assert.equal(part.body.status, "refunded");
  assert.equal(h.sent.length, 2, "partial refund is not reported to the Gateway");

  const full = await h.req("POST", "/refunds", { holdId: held.body.holdId, amountTetri: 3_000, reason: "rest" });
  assert.equal(full.status, 201);
  assert.equal(h.sent.length, 3);
  assert.equal(h.sent[2]!.event, "refunded");
  assert.equal(h.sent[2]!.amountTetri, 5_000);

  const after = await h.req("GET", `/holds/${held.body.holdId}`);
  assert.equal(after.body.status, "refunded");

  const tooLate = await h.req("POST", "/refunds", { holdId: held.body.holdId, amountTetri: 1, reason: "again" });
  assert.equal(tooLate.status, 409);
  assert.equal(tooLate.body.error.code, "INVALID_STATE");
});

test("bad input: invalid JSON, schema failures, floats, non-empty release body", async () => {
  const h = harness();

  const badJson = await h.req("POST", "/holds", "{not json");
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.error.code, "INVALID_JSON");

  const missing = await h.req("POST", "/holds", { orderId: orderId(), mandateId: MND, amountTetri: 100, idempotencyKey: "idem-abcdefgh" });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error.code, "INVALID_INPUT");

  const float = await h.hold({ amountTetri: 12.5 });
  assert.equal(float.status, 400);
  assert.equal(float.body.error.code, "INVALID_INPUT");

  const release = await h.req("POST", "/holds/hold_whatever/release", { extra: true });
  assert.equal(release.status, 400);
  assert.equal(release.body.error.code, "INVALID_INPUT");
});
