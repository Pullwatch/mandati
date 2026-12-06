// The diaspora story on the mandate: who pays from abroad and who receives in Kutaisi. The signed
// IntentMandate has no field for the recipient, so both go into its `note`, one per line, and are
// therefore covered by the signature. No contract change.
import type { Category } from "@mandati/shared";
import type { Text } from "./text.ts";

const T = (ka: string, en: string): Text => ({ ka, en });

export type Family = { recipient: string; sender: string; note: string };

const RECIPIENT = "მიმღები: ";
const SENDER = "გამგზავნი: ";
const CITY = ", ქუთაისი";

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export function familyNote(recipient: string, sender: string, place: string, note: string): string {
  const who = oneLine(recipient);
  if (!who) return note.trim();
  const from = [oneLine(sender), oneLine(place)].filter(Boolean).join(", ");
  return [`${RECIPIENT}${who}${CITY}`, `${SENDER}${from}`, oneLine(note)].filter(Boolean).join("\n").slice(0, 500);
}

/** null for a note that was not written by the onboarding form. */
export function readFamily(note: string | undefined): Family | null {
  const [first, second, ...rest] = (note ?? "").split("\n");
  if (!first?.startsWith(RECIPIENT) || !first.endsWith(CITY) || !second?.startsWith(SENDER)) return null;
  return { recipient: first.slice(RECIPIENT.length, -CITY.length), sender: second.slice(SENDER.length), note: rest.join("\n") };
}

export type PresetId = "medicine" | "groceries" | "both";

export type Preset = { id: PresetId; name: Text; hint: Text; budgetGel: string; stepUpGel: string; categories: Category[]; days: number };

/** Sensible starting limits; every one can be changed before signing. The threshold is 80 GEL. */
export const PRESETS: Preset[] = [
  { id: "both", name: T("წამლები და სურსათი", "Medicine and groceries"), hint: T("კვირის საყიდლები", "A week of shopping"), budgetGel: "250", stepUpGel: "80", categories: ["pharmacy", "grocery"], days: 7 },
  { id: "medicine", name: T("მხოლოდ წამლები", "Medicine only"), hint: T("ორი კვირის მარაგი", "Two weeks of supplies"), budgetGel: "150", stepUpGel: "80", categories: ["pharmacy"], days: 14 },
  { id: "groceries", name: T("მხოლოდ სურსათი", "Groceries only"), hint: T("კვირის პროდუქტები", "A week of food"), budgetGel: "150", stepUpGel: "80", categories: ["grocery"], days: 7 },
];

export const RECIPIENTS = ["დედა", "მამა", "ბებია", "ბაბუა"];

export const FAMILY = {
  step1: T("ვინ აგზავნის ფულს", "Who is paying from abroad"),
  step2: T("ვინ იღებს ქუთაისში", "Who receives in Kutaisi"),
  step3: T("რისთვის და რამდენ ხანს", "What for, and for how long"),
  step4: T("როგორ გადაიხადოს", "How to pay"),
  stepAmount: T("რამდენი", "How much"),
  budgetBig: T("რამდენი შეუძლია დახარჯოს აგენტმა სულ", "Total the agent may spend"),
  budgetChips: T("სწრაფი არჩევანი: საერთო თანხა", "Quick pick: total"),
  askAbove: T("ჯერ მკითხე, თუ გადახდა მეტია, ვიდრე", "Ask me before any payment above"),
  askChips: T("სწრაფი არჩევანი: დასტურის ზღვარი", "Quick pick: approval threshold"),
  askHint: T("საერთო თანხაზე მეტი ვერ იქნება. 0 ნიშნავს, რომ ყოველ გადახდაზე გკითხავთ.", "Never more than the total. 0 means you are asked about every payment."),
  templates: T("ან დაიწყეთ ნიმუშიდან", "Or start from a template"),
  liveSummary: T("მოკლედ", "In short"),
  place: T("საიდან (ქალაქი ან ქვეყანა)", "From where (city or country)"),
  recipient: T("მიმღები", "Recipient"),
  recipientHint: T("სახელი ან ნათესაური კავშირი", "A name, or who they are to you"),
  city: T("მიწოდება: ქუთაისი", "Delivery: Kutaisi"),
  presets: T("აირჩიეთ ნიმუში", "Pick a starting point"),
  summary: T("რას აწერთ ხელს", "What you are signing"),
  sumFrom: T("აგზავნის", "Paying"),
  sumTo: T("იღებს", "Receiving"),
  sumBuys: T("შეუძლია იყიდოს", "May buy"),
  sumLimit: T("სულ არაუმეტეს", "Total at most"),
  sumAsk: T("ჯერ თქვენ გკითხავთ, თუ გადახდა მეტია, ვიდრე", "Asks you first for any payment above"),
  sumFor: T("მოქმედებს", "Valid for"),
  noRecipient: T("ჩაწერეთ, ვინ იღებს საყიდლებს.", "Say who receives the shopping."),
} satisfies Record<string, Text>;
