// A mandate the Gateway no longer knows (stack restarted) is recognised however the error arrives,
// and the reset forgets exactly the two remembered-mandate keys.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ServiceError } from "../lib/api.ts";
import { hiddenCount, visibleItems } from "../lib/shortList.ts";
import { STORED_MANDATE_KEYS, clearStoredMandate, isStaleMandate } from "../lib/stale.ts";
import { UI } from "../lib/text.ts";
import { LAB } from "../lib/attacklab/text.ts";

const GEORGIAN = /[ა-ჰ]/;

test("MANDATE_NOT_FOUND and 'unknown mandate' are stale, in every shape the app sees", () => {
  assert.equal(isStaleMandate(new ServiceError("api", "gateway", "MANDATE_NOT_FOUND", "unknown mandate mnd_abc", 404)), true);
  assert.equal(isStaleMandate(new ServiceError("api", "gateway", "HTTP_ERROR", "unknown mandate mnd_abc", 404)), true);
  assert.equal(isStaleMandate(new Error("MANDATE_NOT_FOUND: unknown mandate mnd_abc")), true);
  assert.equal(isStaleMandate("Unknown mandate mnd_abc"), true);
  assert.equal(isStaleMandate({ error: { code: "MANDATE_NOT_FOUND", message: "x" } }), true);
  assert.equal(isStaleMandate({ code: "MANDATE_NOT_FOUND" }), true);
});

test("other failures are not stale", () => {
  for (const e of [
    null,
    undefined,
    "",
    new ServiceError("down", "gateway", "SERVICE_DOWN", "gateway is not reachable", 0),
    new ServiceError("api", "gateway", "MANDATE_REVOKED", "mandate revoked", 409),
    new ServiceError("api", "agent", "RUN_NOT_FOUND", "unknown run", 404),
    new Error("budget exceeded"),
    { error: { code: "OVER_BUDGET" } },
    42,
  ]) assert.equal(isStaleMandate(e), false, String(e));
  const loop: { error?: unknown } = {};
  loop.error = loop;
  assert.equal(isStaleMandate(loop), false);
});

test("the reset forgets the wallet session and the demo run, and nothing else", () => {
  assert.deepEqual([...STORED_MANDATE_KEYS], ["mandati.session.v1", "mandati.demo.v1"]);
  const map = new Map([["mandati.session.v1", "{}"], ["mandati.demo.v1", "{}"], ["mandati.control.phone.mandateId.v1", "mnd_x"]]);
  const store = { removeItem: (k: string) => void map.delete(k) };
  const refusing = { removeItem: () => { throw new Error("SecurityError"); } };
  clearStoredMandate([store, refusing, null, undefined]);
  assert.deepEqual([...map.keys()], ["mandati.control.phone.mandateId.v1"]);
});

test("the stale card text is calm and in both languages, without an error code", () => {
  for (const x of [UI.staleTitle, UI.staleBody, UI.staleReset, LAB.showAll, LAB.showFewer]) {
    assert.match(x.ka, GEORGIAN);
    assert.ok(x.en && !GEORGIAN.test(x.en));
    assert.doesNotMatch(`${x.ka} ${x.en}`, /MANDATE_NOT_FOUND|mnd_/);
  }
  assert.equal(UI.staleTitle.en, "This mandate is from an earlier session");
});

test("long lists show three, then everything on demand", () => {
  const items = ["a", "b", "c", "d", "e"];
  assert.deepEqual(visibleItems(items, false), ["a", "b", "c"]);
  assert.deepEqual(visibleItems(items, true), items);
  assert.deepEqual(visibleItems(["a", "b"], false), ["a", "b"]);
  assert.equal(hiddenCount(5), 2);
  assert.equal(hiddenCount(3), 0);
  assert.equal(hiddenCount(0), 0);
});
