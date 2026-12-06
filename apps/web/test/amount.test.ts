// The "how much" controls: chips, sliders and the live summary line. Money stays integer tetri.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BUDGET_CHIPS_GEL, BUDGET_SLIDER, STEP_UP_CHIPS_GEL, chipOn, dayText, gelText, limitLine, pickBudget, sliderValue, stepUpChipAllowed, stepUpSliderMax } from "../lib/amount.ts";
import { FAMILY } from "../lib/family.ts";
import { DEFAULT_DRAFT, draftProblems, parseGel } from "../lib/mandate.ts";

const GEORGIAN = /[ა-ჰ]/;

test("field text round-trips through integer tetri", () => {
  assert.equal(gelText(25000), "250");
  assert.equal(gelText(1250), "12.50");
  assert.equal(gelText(0), "0");
  for (const g of [...BUDGET_CHIPS_GEL, ...STEP_UP_CHIPS_GEL]) assert.equal(parseGel(gelText(g * 100)), g * 100);
});

test("a chip is pressed for any spelling of its amount, and not for other or broken text", () => {
  assert.equal(chipOn("250", 250), true);
  assert.equal(chipOn("250.00", 250), true);
  assert.equal(chipOn("250,0", 250), true);
  assert.equal(chipOn("250.5", 250), false);
  assert.equal(chipOn("", 0), false);
  assert.equal(chipOn("abc", 50), false);
});

test("a budget chip or slider pulls the threshold down to the budget, never up", () => {
  assert.deepEqual(pickBudget({ budgetGel: "250", stepUpGel: "80" }, 5000), { budgetGel: "50", stepUpGel: "50" });
  assert.deepEqual(pickBudget({ budgetGel: "250", stepUpGel: "80" }, 50000), { budgetGel: "500", stepUpGel: "80" });
  assert.deepEqual(pickBudget({ budgetGel: "250", stepUpGel: "80" }, 8000), { budgetGel: "80", stepUpGel: "80" });
  // A threshold that does not parse is left for draftProblems to report, not overwritten.
  assert.deepEqual(pickBudget({ budgetGel: "250", stepUpGel: "x" }, 5000), { budgetGel: "50", stepUpGel: "x" });
  for (const g of BUDGET_CHIPS_GEL) {
    const d = { ...DEFAULT_DRAFT, ...pickBudget(DEFAULT_DRAFT, g * 100) };
    assert.deepEqual(draftProblems(d), [], `budget chip ${g}`);
  }
});

test("threshold chips above a valid budget are not offered; typing still gets the existing message", () => {
  assert.equal(stepUpChipAllowed("50", 80), false);
  assert.equal(stepUpChipAllowed("50", 50), true);
  assert.equal(stepUpChipAllowed("250", 80), true);
  assert.equal(stepUpChipAllowed("", 80), true);
  assert.deepEqual(draftProblems({ ...DEFAULT_DRAFT, budgetGel: "50", stepUpGel: "80" }), ["stepUpOverBudget"]);
});

test("sliders stay in range and the threshold slider ends at the budget", () => {
  assert.equal(stepUpSliderMax(25000), 25000);
  assert.equal(stepUpSliderMax(0), 500);
  assert.equal(sliderValue(200000, BUDGET_SLIDER.min, BUDGET_SLIDER.max), BUDGET_SLIDER.max);
  assert.equal(sliderValue(100, BUDGET_SLIDER.min, BUDGET_SLIDER.max), BUDGET_SLIDER.min);
  assert.equal(sliderValue(25000, BUDGET_SLIDER.min, BUDGET_SLIDER.max), 25000);
  for (const g of BUDGET_CHIPS_GEL) assert.ok(g * 100 >= BUDGET_SLIDER.min && g * 100 <= BUDGET_SLIDER.max && (g * 100) % BUDGET_SLIDER.step === 0, `${g}`);
});

test("the live summary line states total, threshold, days and categories in both languages", () => {
  const x = limitLine(25000, 8000, 7, ["pharmacy", "grocery"]);
  assert.equal(x.en, "Agent may spend up to 250.00 ₾ in total; asks you above 80.00 ₾; valid 7 days; only at: Pharmacy, Grocery.");
  assert.match(x.ka, GEORGIAN);
  assert.match(x.ka, /250\.00 ₾.*80\.00 ₾.*7 დღე.*აფთიაქი, სურსათი/);
  assert.match(limitLine(5000, 0, 1, ["grocery"]).en, /asks you before every payment; valid 1 day; only at: Grocery\.$/);
  assert.match(limitLine(5000, 0, 1, []).en, /only at: —\.$/);
  assert.deepEqual(dayText(14), { ka: "14 დღე", en: "14 days" });
});

test("every onboarding string keeps both languages", () => {
  for (const [key, x] of Object.entries(FAMILY)) {
    assert.match(x.ka, GEORGIAN, key);
    assert.ok(x.en && !GEORGIAN.test(x.en), key);
  }
});
