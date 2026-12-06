// Builds and signs an IntentMandate in the browser. The private key is made for this one signature and
// then dropped: it is never stored or sent. The Gateway keeps the public key with the mandate.
import { IntentMandate, generateSigner, gelToTetri, newId, signMandate } from "@mandati/shared";
import type { Category, Rail, SignedMandate } from "@mandati/shared";
import { familyNote } from "./family.ts";

export type MandateDraft = {
  displayName: string;
  budgetGel: string;
  stepUpGel: string;
  categories: Category[];
  rails: Rail[];
  days: number;
  note: string;
  /** Diaspora onboarding: where the payer is, and who receives in Kutaisi. Both go into the signed note. */
  payerPlace: string;
  recipient: string;
};

export const DEFAULT_DRAFT: MandateDraft = {
  displayName: "ნინო",
  budgetGel: "250",
  stepUpGel: "80",
  categories: ["pharmacy", "grocery"],
  rails: ["tbc", "solana"],
  days: 7,
  note: "",
  payerPlace: "ბერლინი",
  recipient: "დედა",
};

export type DraftProblem = "name" | "budget" | "stepUp" | "stepUpOverBudget" | "categories" | "rails";

export function parseGel(text: string): number | null {
  try {
    return gelToTetri(text.replace(",", "."));
  } catch {
    return null;
  }
}

export function draftProblems(d: MandateDraft): DraftProblem[] {
  const problems: DraftProblem[] = [];
  const budget = parseGel(d.budgetGel);
  const stepUp = parseGel(d.stepUpGel);
  if (!d.displayName.trim()) problems.push("name");
  if (budget === null || budget < 1) problems.push("budget");
  if (stepUp === null) problems.push("stepUp");
  if (budget !== null && stepUp !== null && stepUp > budget) problems.push("stepUpOverBudget");
  if (!d.categories.length) problems.push("categories");
  if (!d.rails.length) problems.push("rails");
  return problems;
}

export function buildMandate(d: MandateDraft, now: Date = new Date()): IntentMandate {
  if (draftProblems(d).length) throw new Error("mandate draft is not valid");
  const note = familyNote(d.recipient, d.displayName, d.payerPlace, d.note);
  return IntentMandate.parse({
    id: newId("mnd"),
    version: 1,
    principal: { displayName: d.displayName.trim(), locale: "ka" },
    agentId: "mandati-agent-v1",
    currency: "GEL",
    budgetTetri: parseGel(d.budgetGel),
    stepUpAboveTetri: parseGel(d.stepUpGel),
    allowedCategories: d.categories,
    rails: d.rails,
    deliveryCity: "Kutaisi",
    ...(note ? { note } : {}),
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + d.days * 86_400_000).toISOString(),
    nonce: globalThis.crypto.randomUUID(),
  });
}

export async function signDraft(d: MandateDraft, now: Date = new Date()): Promise<SignedMandate> {
  return signMandate(buildMandate(d, now), await generateSigner());
}
