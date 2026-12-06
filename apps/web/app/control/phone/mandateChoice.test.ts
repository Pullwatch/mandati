// Which mandate the phone shows and where the choice is kept.
// Run: node --test "app/control/phone/*.test.ts" (from apps/web).
import { test } from "node:test";
import assert from "node:assert/strict";
import { STORAGE_KEY, clearStored, demoMandateFromEnv, initialMandate, parseMandateInput, readStored, writeStored } from "./mandateChoice.ts";

const A = "mnd_eq9mags4kh9bf9gsghdn";
const B = "mnd_rjp5tq4155k95xnywdst";

function fakeStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { map: m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

test("the key belongs to the control room, not the wallet app", () => {
  assert.equal(STORAGE_KEY, "mandati.control.phone.mandateId.v1");
  assert.notEqual(STORAGE_KEY, "mandati.session.v1");
  const s = fakeStorage({ "mandati.session.v1": "{}" });
  writeStored(s, A);
  assert.deepEqual([...s.map.keys()].sort(), ["mandati.control.phone.mandateId.v1", "mandati.session.v1"]);
  assert.equal(s.map.get("mandati.session.v1"), "{}", "wallet app data untouched");
});

test("store: read, write, clear; junk and broken storage are ignored", () => {
  const s = fakeStorage();
  assert.equal(readStored(s), null);
  writeStored(s, A);
  assert.equal(readStored(s), A);
  clearStored(s);
  assert.equal(readStored(s), null);
  assert.equal(readStored(fakeStorage({ [STORAGE_KEY]: "not-an-id" })), null);
  const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }, removeItem: () => { throw new Error("denied"); } };
  assert.equal(readStored(broken), null);
  assert.doesNotThrow(() => writeStored(broken, A));
  assert.equal(readStored(null), null);
});

test("first load: a valid ?mandate= wins over the stored one", () => {
  assert.deepEqual(initialMandate(B, A), { id: B, source: "url", paramError: null });
  assert.deepEqual(initialMandate(undefined, A), { id: A, source: "stored", paramError: null });
  assert.deepEqual(initialMandate(undefined, null), { id: null, source: null, paramError: null });
  assert.deepEqual(initialMandate("", A), { id: A, source: "stored", paramError: null });
});

test("first load: a bad ?mandate= is reported, the stored one is kept", () => {
  assert.deepEqual(initialMandate("mnd_bad!", A), { id: A, source: "stored", paramError: "The mandate id in the link is not valid." });
  assert.deepEqual(initialMandate("../../health", null), { id: null, source: null, paramError: "The mandate id in the link is not valid." });
});

test("input: ids, pasted links and spaces are accepted; anything else explains why", () => {
  assert.deepEqual(parseMandateInput(`  ${A} `), { ok: true, id: A });
  assert.deepEqual(parseMandateInput(`http://localhost:3000/control/phone?mandate=${A}&tab=more`), { ok: true, id: A });
  assert.deepEqual(parseMandateInput(""), { ok: false, message: "Enter a mandate id." });
  assert.deepEqual(parseMandateInput("ord_grocerydemo0001"), { ok: false, message: "A mandate id starts with mnd_." });
  assert.deepEqual(parseMandateInput("mnd_x"), { ok: false, message: "This is not a valid mandate id." });
  assert.deepEqual(parseMandateInput("mnd_<script>"), { ok: false, message: "This is not a valid mandate id." });
});

test("demo mandate from NEXT_PUBLIC_DEMO_MANDATE_ID: only if set and valid", () => {
  assert.equal(demoMandateFromEnv(A), A);
  assert.equal(demoMandateFromEnv(` ${A}\n`), A);
  assert.equal(demoMandateFromEnv(undefined), null);
  assert.equal(demoMandateFromEnv(""), null);
  assert.equal(demoMandateFromEnv("latest"), null);
});
