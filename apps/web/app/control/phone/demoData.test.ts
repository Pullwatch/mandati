// Run: node --test "app/control/phone/*.test.ts" (from apps/web).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEMO, formatGel, maskedAccount, railShares, remainingTetri, spentTetri } from "./demoData.ts";

test("demo data is marked mock", () => {
  assert.equal(DEMO.source, "mock");
});

test("all amounts are integer tetri", () => {
  for (const t of [DEMO.mandate.budgetTetri, DEMO.mandate.stepUpTetri, ...Object.values(DEMO.spentByRail)]) assert.ok(Number.isSafeInteger(t) && t >= 0, String(t));
});

test("demo story: 250 GEL budget, approval above 80 GEL", () => {
  assert.equal(formatGel(DEMO.mandate.budgetTetri), "250.00 ₾");
  assert.equal(formatGel(DEMO.mandate.stepUpTetri), "80.00 ₾");
});

test("spent is the sum of the rails and remaining = budget - spent", () => {
  assert.equal(spentTetri(), 8_320);
  assert.equal(remainingTetri(), 16_680);
  assert.equal(formatGel(remainingTetri()), "166.80 ₾");
  assert.ok(remainingTetri() >= 0);
});

test("rail shares add up to spent and stay within 100%", () => {
  const shares = railShares();
  assert.deepEqual(shares.map((s) => s.rail), ["tbc", "solana"]);
  assert.equal(shares.reduce((a, s) => a + s.tetri, 0), spentTetri());
  assert.ok(shares.reduce((a, s) => a + s.percent, 0) <= 100);
});

test("account is masked: only 4 digits shown", () => {
  const m = maskedAccount();
  assert.match(m, /•••• \d{4}$/);
  assert.equal(m.replace(/\D/g, "").length, 4);
});
