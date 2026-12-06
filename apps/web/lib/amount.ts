// The "how much" controls of the mandate form: quick-pick chips, sliders and the one-line summary.
// Pure functions over the draft's GEL text; money is converted to integer tetri only through parseGel.
import { formatGel, tetriToGel } from "@mandati/shared";
import type { Category } from "@mandati/shared";
import type { MandateDraft } from "./mandate.ts";
import { parseGel } from "./mandate.ts";
import { CATEGORY } from "./text.ts";
import type { Text } from "./text.ts";

export const BUDGET_CHIPS_GEL = [50, 100, 250, 500] as const;
export const STEP_UP_CHIPS_GEL = [0, 30, 50, 80] as const;
/** Budget slider, in tetri: 50 to 1000 GEL in 10 GEL steps. The text field accepts any amount. */
export const BUDGET_SLIDER = { min: 5000, max: 100000, step: 1000 } as const;
export const STEP_UP_SLIDER_STEP = 500;

/** Field text in GEL from integer tetri: 25000 -> "250", 1250 -> "12.50". */
export const gelText = (tetri: number): string => tetriToGel(tetri).replace(/\.00$/, "");

/** Is this chip the amount currently in the field? "80", "80.00" and "80,0" all match the 80 chip. */
export const chipOn = (text: string, chipGel: number): boolean => parseGel(text) === chipGel * 100;

/** A threshold chip above a valid budget would make the mandate unsignable, so it is not offered. */
export function stepUpChipAllowed(budgetText: string, chipGel: number): boolean {
  const budget = parseGel(budgetText);
  return budget === null || chipGel * 100 <= budget;
}

type Amounts = Pick<MandateDraft, "budgetGel" | "stepUpGel">;

/**
 * A budget picked with a chip or the slider. The threshold is pulled down to the new budget if it
 * would exceed it. Typing in the field does not use this, so the threshold never jumps mid-keystroke;
 * a typed budget below the threshold is reported by draftProblems as before.
 */
export function pickBudget(d: Amounts, budgetTetri: number): Amounts {
  const stepUp = parseGel(d.stepUpGel);
  return { budgetGel: gelText(budgetTetri), stepUpGel: stepUp !== null && stepUp > budgetTetri ? gelText(budgetTetri) : d.stepUpGel };
}

/** Highest value of the threshold slider: the budget, so the slider cannot go past it. */
export const stepUpSliderMax = (budgetTetri: number): number => Math.max(STEP_UP_SLIDER_STEP, budgetTetri);

/** Slider position for a typed amount, kept inside the slider's range so the thumb never jumps off. */
export const sliderValue = (tetri: number, min: number, max: number): number => Math.min(max, Math.max(min, tetri));

export const dayText = (n: number): Text => ({ ka: `${n} დღე`, en: `${n} ${n === 1 ? "day" : "days"}` });

/** The live one-line summary above the sign button, in both languages. Amounts in integer tetri. */
export function limitLine(budgetTetri: number, stepUpTetri: number, days: number, categories: readonly Category[]): Text {
  const total = formatGel(budgetTetri);
  const above = formatGel(stepUpTetri);
  const day = dayText(days);
  const where = (lang: "ka" | "en") => categories.map((c) => CATEGORY[c][lang]).join(", ") || "—";
  return {
    ka: `აგენტს სულ შეუძლია დახარჯოს არაუმეტეს ${total}; ${stepUpTetri === 0 ? "ყოველ გადახდაზე ჯერ თქვენ გკითხავთ" : `ჯერ თქვენ გკითხავთ, თუ გადახდა მეტია, ვიდრე ${above}`}; მოქმედებს ${day.ka}; მხოლოდ: ${where("ka")}.`,
    en: `Agent may spend up to ${total} in total; ${stepUpTetri === 0 ? "asks you before every payment" : `asks you above ${above}`}; valid ${day.en}; only at: ${where("en")}.`,
  };
}
