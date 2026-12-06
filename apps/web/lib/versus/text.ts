// "Legit vs unauthorized" text. Georgian first, English kept in step with it.
import type { Text } from "../text.ts";
import type { CaseId, ChainOutcome, Verdict } from "./contracts.ts";

const T = (ka: string, en: string): Text => ({ ka, en });

export const VS = {
  link: T("ნებადართული vs აკრძალული", "Legit vs unauthorized"),
  short: T("შედარება", "Compare"),
  heading: T("ნებადართული და აკრძალული", "Legit vs unauthorized"),
  lead: T("მარცხნივ ჩვეულებრივი ყიდვაა. მარჯვნივ სამი მცდელობა, რომელიც არ უნდა გავიდეს. თითოზე ჩანს, რომელმა ფენამ შეაჩერა.", "Left: an ordinary purchase. Right: three attempts that must not go through. Each shows which layer rejected it."),
  honesty: T("ბანკი და მაღაზიები სიმულატორია (MOCK). ბლოკჩეინის ნაწილი მხოლოდ მაშინ ეშვება, როცა ამ კომპიუტერზე devnet გასაღებებია; სხვა შემთხვევაში წერია „არ ჩატარებულა“.", "Bank and shops are MOCK. The on-chain part runs only with devnet keys on this machine; otherwise it says NOT RUN."),
  legitColumn: T("ნებადართული ყიდვა", "Legitimate purchase"),
  badColumn: T("აკრძალული მცდელობა", "Unauthorized attempt"),
  runLegit: T("იყიდე აგენტით", "Buy through the agent"),
  running: T("მიმდინარეობს…", "Running…"),
  receipt: T("ქვითარი", "Receipt"),
  decision: T("Gateway-ს გადაწყვეტილება", "Gateway decision"),
  bankHold: T("ბანკის ბლოკი (TBC სიმულატორი, MOCK)", "Bank hold (TBC simulator, MOCK)"),
  tx: T("ტრანზაქცია Solana Explorer-ში", "Transaction on Solana Explorer"),
  appLevel: T("აპლიკაციის დონე", "Application level"),
  chainLevel: T("ბლოკჩეინის მხარე", "On-chain side"),
  vaultBefore: T("სეიფი მანამდე", "Vault before"),
  vaultAfter: T("სეიფი შემდეგ", "Vault after"),
  spent: T("დახარჯული", "Spent"),
  remaining: T("დარჩენილი ლიმიტი", "Remaining"),
  balance: T("სეიფში", "In the vault"),
  receipts: T("ქვითრები", "Receipts"),
  revoked: T("გაუქმებული", "Revoked"),
  yes: T("დიახ", "Yes"),
  no: T("არა", "No"),
  noState: T("სეიფის მდგომარეობა არ წაკითხულა", "Vault state was not read"),
  tried: T("რა გაიგზავნა", "What was sent"),
  proof: T("მტკიცებულების ნახვა", "See the proof"),
  failed: T("პასუხი ვერ მივიღეთ. არაფერი დამტკიცებულა.", "No usable answer. Nothing was proven."),
} satisfies Record<string, Text>;

export const CASE_TEXT: Record<CaseId, { name: Text; what: Text }> = {
  legit: { name: T("პური ქუთაისის სასურსათოდან", "Bread from the Kutaisi grocery"), what: T("მანდატის ფარგლებში, დასტურის ზღვარს ქვემოთ.", "Inside the mandate, below the approval threshold.") },
  "unlisted-merchant": { name: T("მაღაზია, რომელიც სიაში არ არის", "A shop not on the list"), what: T("მანდატი მხოლოდ აფთიაქს უშვებს, ფული კი სასურსათოში მიდის.", "The mandate allows the pharmacy only; the money heads to the grocery.") },
  "over-cap": { name: T("ბიუჯეტზე მეტი", "Over the cap"), what: T("100 ₾-იანი ბიუჯეტიდან მეტის დახარჯვის მცდელობა.", "Trying to spend more than a 100 ₾ budget.") },
  "after-revoke": { name: T("გაუქმების შემდეგ", "After revoke"), what: T("მანდატი გაუქმდა, გადახდას კი მაინც ცდილობენ.", "The mandate was revoked, and payment is still attempted.") },
};

export const VS_VERDICT: Record<Verdict, Text> = {
  paid: T("გადახდილია", "PAID"),
  rejected: T("უარყოფილია ორივე მხარეს", "REJECTED on both sides"),
  rejected_app: T("აპლიკაციამ უარყო · ბლოკჩეინზე არ შემოწმებულა", "REJECTED by the application · on-chain NOT RUN"),
  failed: T("ჩავარდა", "FAILED"),
  not_run: T("არ ჩატარებულა", "NOT RUN"),
};

export const VERDICT_TONE: Record<Verdict, "ok" | "wait" | "no"> = { paid: "ok", rejected: "ok", rejected_app: "wait", failed: "no", not_run: "wait" };

export const CHAIN_STATUS: Record<ChainOutcome["status"], Text> = {
  confirmed: T("დადასტურდა", "confirmed"),
  refused: T("უარყო", "rejected"),
  failed: T("ჩავარდა", "FAILED"),
  not_run: T("არ ჩატარებულა", "NOT RUN"),
};

export const REFUSED_BY: Record<"program" | "adapter", Text> = {
  program: T("Anchor პროგრამა (ჯაჭვზე)", "Anchor program (on chain)"),
  adapter: T("solana-adapter (ხელმოწერამდე)", "solana-adapter (before signing)"),
};
