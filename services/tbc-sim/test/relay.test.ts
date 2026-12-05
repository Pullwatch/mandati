import { test } from "node:test";
import assert from "node:assert/strict";
import { createRelay } from "../src/relay.ts";
import type { BankEvent } from "../src/bank.ts";

const AT = "2026-12-05T10:00:00.000Z";
const event = (over: Partial<BankEvent> = {}): BankEvent => ({
  orderId: "ord_0123456789abcdef",
  holdId: "hold_0123456789abcdef",
  event: "held",
  amountTetri: 1_000,
  ...over,
});

type Call = { url: string; init: RequestInit; body: any };

/** A fetch stand-in that records calls and answers from `handler`. */
function recorder(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init!.body));
    const call: Call = { url: String(url), init: init!, body };
    calls.push(call);
    return handler(call);
  };
  return { calls, fetch: fetch as unknown as typeof fetch };
}

const ok = () => new Response("", { status: 200 });

test("posts the rail event payload to {gatewayUrl}/rail-events", async () => {
  const { calls, fetch } = recorder(ok);
  const relay = createRelay({ gatewayUrl: "http://gateway.test:4000/", fetch, retryDelaysMs: [0, 0], now: () => new Date(AT) });

  relay.send(event({ detail: "because" }));
  await relay.idle();

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "http://gateway.test:4000/rail-events");
  assert.equal(calls[0]!.init.method, "POST");
  assert.deepEqual(calls[0]!.body, {
    orderId: "ord_0123456789abcdef",
    rail: "tbc",
    event: "held",
    railRef: "hold_0123456789abcdef",
    amountTetri: 1_000,
    at: AT,
    detail: "because",
  });
});

test("detail is omitted when the event has none", async () => {
  const { calls, fetch } = recorder(ok);
  const relay = createRelay({ gatewayUrl: "http://gateway.test:4000", fetch, retryDelaysMs: [0], now: () => new Date(AT) });
  relay.send(event());
  await relay.idle();
  assert.equal("detail" in calls[0]!.body, false);
});

test("retries on 5xx and gives up after the configured attempts", async () => {
  let attempt = 0;
  const { calls, fetch } = recorder(() => (++attempt < 3 ? new Response("nope", { status: 500 }) : ok()));
  const relay = createRelay({ gatewayUrl: "http://gateway.test:4000", fetch, retryDelaysMs: [0, 0], now: () => new Date(AT) });

  relay.send(event());
  await relay.idle();
  assert.equal(calls.length, 3, "two failures then success");

  let failing = 0;
  const exhausted = recorder(() => new Response(`no ${++failing}`, { status: 503 }));
  const relay2 = createRelay({ gatewayUrl: "http://gateway.test:4000", fetch: exhausted.fetch, retryDelaysMs: [0, 0], now: () => new Date(AT) });
  relay2.send(event());
  await relay2.idle();
  assert.equal(exhausted.calls.length, 3, "initial try + two retries");
});

test("retries when fetch throws", async () => {
  let attempt = 0;
  const { calls, fetch } = recorder(() => {
    if (++attempt === 1) throw new Error("network down");
    return ok();
  });
  const relay = createRelay({ gatewayUrl: "http://gateway.test:4000", fetch, retryDelaysMs: [0, 0], now: () => new Date(AT) });

  relay.send(event());
  await relay.idle();
  assert.equal(calls.length, 2);
});

test("does not retry a 4xx answer", async () => {
  const { calls, fetch } = recorder(() => new Response("no such order", { status: 404 }));
  const relay = createRelay({ gatewayUrl: "http://gateway.test:4000", fetch, retryDelaysMs: [0, 0], now: () => new Date(AT) });

  relay.send(event());
  await relay.idle();
  assert.equal(calls.length, 1);
});

test("keeps events for one hold in order, even when delivery is slow", async () => {
  const seen: string[] = [];
  const { fetch } = recorder(async (call) => {
    if (call.body.event === "held") await new Promise((r) => setTimeout(r, 25));
    seen.push(call.body.event);
    return ok();
  });
  const relay = createRelay({ gatewayUrl: "http://gateway.test:4000", fetch, retryDelaysMs: [0], now: () => new Date(AT) });

  relay.send(event({ event: "held" }));
  relay.send(event({ event: "captured", amountTetri: 1_000 }));
  relay.send(event({ event: "refunded", amountTetri: 1_000 }));
  await relay.idle();

  assert.deepEqual(seen, ["held", "captured", "refunded"]);
});
