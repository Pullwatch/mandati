// Demo Mode text: the three-minute story. Georgian first, English kept in step with it.
import type { Badge, CheckStatus } from "./demo.ts";
import type { Text } from "./text.ts";

const T = (ka: string, en: string): Text => ({ ka, en });

export const DEMO = {
  link: T("დემო", "Demo"),
  heading: T("სამწუთიანი დემო", "Three-minute demo"),
  lead: T("ნინო საზღვარგარეთაა და დედისთვის ქუთაისში საყიდლებს აგენტს ავალებს. ფულის კონტროლი ნინოს რჩება.", "Nino is abroad and hands mum's shopping in Kutaisi to an agent. Nino keeps control of the money."),
  honesty: T("ყველა ნაბიჯი გაშვებულ სერვისებზე სრულდება. რაც ვერ შესრულდა, წერია „არ ჩატარებულა“. ბანკი და მაღაზიები სიმულაციაა.", "Every step runs on the live services. What could not run says NOT RUN. Bank and shops are simulated."),
  run: T("გაშვება", "Run step"),
  again: T("თავიდან", "Run again"),
  running: T("მიმდინარეობს…", "Running…"),
  restart: T("დემო თავიდან", "Restart the demo"),
  locked: T("ჯერ წინა ნაბიჯი გაუშვით.", "Run the previous step first."),
  elapsed: T("გასული დრო", "Elapsed"),
  mockPress: T("MOCK ღილაკი: დადასტურება", "MOCK button: approve"),
  mockDeny: T("MOCK ღილაკი: უარი", "MOCK button: deny"),
  mockNote: T("ეს ღილაკი Telegram-ის ღილაკს ცვლის და მხოლოდ მაშინ მუშაობს, როცა ბოტი სიმულაციის რეჟიმშია.", "This stands in for the Telegram button and works only while the bot is in mock mode."),
  realWait: T("უპასუხეთ Telegram-ში. გვერდი პასუხს თავად დაინახავს.", "Answer in Telegram. This page will notice by itself."),
  skip: T("დასტურის გარეშე გაგრძელება", "Go on without approval"),
  skipped: T("დასტურს აღარ დავლოდებივართ", "the approval was not waited for"),
  pressFailed: T("ღილაკმა ვერ იმუშავა", "The button did not work"),
  proof: T("ამ მანდატის მტკიცებულება", "Proof for this mandate"),
  versus: T("ყველა აკრძალული მცდელობა", "All unauthorized attempts"),
  lab: T("შეტევის ლაბორატორია", "Attack Lab"),
  attacks: T("შეტევები", "Attacks"),
  separate: T("ეს ნაბიჯი ცალკე სატესტო მანდატს იყენებს.", "This step uses its own throwaway mandate."),
} satisfies Record<string, Text>;

export const STEPS: { title: Text; story: Text }[] = [
  { title: T("მანდატის ხელმოწერა", "Sign the mandate"), story: T("250 ₾, წამლები და სურსათი. 80 ₾-ზე მეტზე ნინოს ჰკითხავს.", "250 ₾, medicine and groceries. Above 80 ₾ it asks Nino.") },
  { title: T("სურსათი: ნებადართულია", "Grocery: ALLOW"), story: T("პატარა შეკვეთა აგენტი თავად იხდის.", "The agent pays a small order by itself.") },
  { title: T("აფთიაქი: ნინოს ეკითხება", "Pharmacy: STEP_UP"), story: T("წნევის აპარატთან ერთად თანხა ზღვარს სცდება.", "With the blood pressure monitor the total passes the threshold.") },
  { title: T("აკრძალული გადახდა იბლოკება", "Unauthorized: blocked"), story: T("ბიუჯეტზე მეტის დახარჯვის მცდელობა, ბანკთან პირდაპირ მისვლაც.", "Trying to overspend, including going straight to the bank.") },
  { title: T("მანდატის გაუქმება", "Revoke"), story: T("ნინო ნებართვას აუქმებს და აგენტი ჩერდება.", "Nino withdraws the permission and the agent stops.") },
  { title: T("აუდიტის შემოწმება", "Verify the audit log"), story: T("მთელი ისტორია ხელმოწერილ მანდატამდე მიდის.", "The whole history traces back to the signed mandate.") },
];

export const BADGE: Record<Badge, Text & { tone: "ok" | "wait" | "no" }> = {
  pass: { ...T("შესრულდა", "PASS"), tone: "ok" },
  partial: { ...T("შესრულდა, ნაწილი არ ჩატარებულა", "PASS · part NOT RUN"), tone: "wait" },
  fail: { ...T("ჩავარდა", "FAIL"), tone: "no" },
  not_run: { ...T("არ ჩატარებულა", "NOT RUN"), tone: "wait" },
  waiting: { ...T("დასტურს ელოდება", "WAITING"), tone: "wait" },
};

export const CHECK: Record<CheckStatus, string> = { pass: "PASS", fail: "FAIL", not_run: "NOT RUN" };
