// Pull-to-refresh and sheet swipe-down rules.
// Run: node --test "app/control/phone/*.test.ts" (from apps/web).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PULL_MAX, PULL_THRESHOLD, pullPhase, resist, sheetShouldClose } from "./pull.ts";

test("pull: half-speed, capped, never negative", () => {
  assert.equal(resist(-50), 0);
  assert.equal(resist(0), 0);
  assert.equal(resist(100), 50);
  assert.equal(resist(1000), PULL_MAX);
});

test("pull: refresh only past the threshold", () => {
  assert.equal(pullPhase(0), "idle");
  assert.equal(pullPhase(resist(60)), "pull", "a short pull does nothing");
  assert.equal(pullPhase(PULL_THRESHOLD - 1), "pull");
  assert.equal(pullPhase(PULL_THRESHOLD), "release");
  assert.equal(pullPhase(resist(210)), "release");
});

test("sheet: closes on a long or fast downward drag only", () => {
  assert.equal(sheetShouldClose(220, 400, 340), true, "far");
  assert.equal(sheetShouldClose(70, 60, 340), true, "fast flick");
  assert.equal(sheetShouldClose(40, 300, 340), false, "short and slow");
  assert.equal(sheetShouldClose(-220, 400, 340), false, "upward");
  assert.equal(sheetShouldClose(220, 400, 0), false, "no height yet");
});
