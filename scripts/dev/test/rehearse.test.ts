import { test } from "node:test";
import assert from "node:assert/strict";
import { BEATS } from "../rehearse.ts";

test("the rehearsal fills exactly three minutes and every step says what is real and what is mock", () => {
  assert.equal(BEATS.reduce((s, b) => s + b.seconds, 0), 180);
  for (const b of BEATS) assert.ok(b.say.length && b.real && b.mock, b.title);
});
