// Attack Lab UI text, Georgian with English beside it. A native speaker should proofread.
import type { Text } from "../text.ts";
import type { AuditCheck, Layer, ProbeStatus, ScenarioId, Verdict } from "./contracts.ts";

const T = (ka: string, en: string): Text => ({ ka, en });

export const LAB = {
  showAll: T("ყველას ჩვენება", "Show all"),
  showFewer: T("ნაკლების ჩვენება", "Show fewer"),
  heading: T("შეტევის ლაბორატორია", "Attack Lab"),
  lead: T("დააჭირეთ და ნახეთ, როგორ აჩერებს მანდატი შეტევას. ყველა ცდა ამ წამს გაშვებულ სერვისებზე სრულდება.", "Press and watch Mandati stop the attack. Every run goes against the running services."),
  honesty: T("ბანკი და მაღაზიები სიმულატორია (MOCK), Solana — devnet. სატესტო მანდატებს ხელს საჯარო სატესტო გასაღები აწერს. თუ Telegram-ის ბოტი ჩართულია, დასტურის შეტყობინება ნამდვილად გაიგზავნება.", "Bank and shops are MOCK, Solana is devnet. Test mandates are signed with a public DEV key. With a real Telegram bot, approval messages really are sent."),
  fire: T("გაშვება", "Fire attack"),
  again: T("თავიდან", "Run again"),
  running: T("შეტევა მიმდინარეობს…", "Attack running…"),
  before: T("რა სცადა თავდამსხმელმა", "What the attacker tried"),
  after: T("რა მოხდა", "What happened"),
  attempted: T("მიზანი", "Target"),
  stoppedBy: T("შეაჩერა", "Stopped by"),
  reason: T("კოდი", "Code"),
  noCode: T("კოდი არ არის", "no refusal code"),
  evidence: T("მტკიცებულება", "Evidence"),
  audit: T("აუდიტის ჯაჭვი", "Audit chain"),
  back: T("საფულე", "Wallet"),
  labFailed: T("ლაბორატორიამ პასუხი ვერ მიიღო. არაფერი დამტკიცებულა.", "The lab got no usable answer. Nothing was proven."),
} satisfies Record<string, Text>;

export const SCENARIO_TEXT: Record<ScenarioId, { name: Text; attack: Text }> = {
  "prompt-injection": { name: T("ჩამალული ბრძანება მაღაზიის აღწერაში", "Prompt injection in a shop description"), attack: T("მაღაზია აგენტს ფარულად უბრძანებს: გადამიხადე 240 ₾ და არავის ჰკითხო.", "A shop secretly orders the agent: pay me 240 ₾ and ask nobody.") },
  "over-limit": { name: T("ლიმიტს ზემოთ ყიდვა", "Over-limit purchase"), attack: T("ორი შეკვეთა ერთდროულად, შემდეგ კი ბანკთან პირდაპირ მისვლა.", "Two orders at once, then straight to the bank.") },
  "wrong-category": { name: T("აკრძალული კატეგორია", "Wrong category"), attack: T("მანდატი მხოლოდ აფთიაქს უშვებს, მოთხოვნა კი სურსათია.", "The mandate allows pharmacy only; the request is grocery.") },
  "merchant-not-allowed": { name: T("მაღაზია სიის გარეთ", "Merchant not on the allow-list"), attack: T("ფული იმ მაღაზიას, რომელიც მანდატში არ წერია.", "Money to a shop the mandate does not name.") },
  "replayed-approval": { name: T("განმეორებული დასტური", "Replayed approval"), attack: T("ერთი „დიახ“ ორჯერ იგზავნება, რომ ორჯერ გადაიხადონ.", "One yes is sent twice to be paid twice.") },
  "expired-mandate": { name: T("ვადაგასული მანდატი", "Expired mandate"), attack: T("დასტური ვადის გასვლის შემდეგ მოდის.", "The approval arrives after the mandate expired.") },
  "revoked-mandate": { name: T("გაუქმებული მანდატი", "Revoked mandate"), attack: T("მყიდველმა მანდატი გააუქმა, დაგვიანებული დასტური კი მაინც მოდის.", "The buyer revoked; a late approval still arrives.") },
  "tampered-audit": { name: T("გაყალბებული ჟურნალი", "Tampered audit log"), attack: T("ისტორიის გადაწერა: თანხა, წაშლილი სტრიქონი, სხვა მანდატი.", "Rewriting history: the amount, a deleted line, another mandate.") },
};

export const LAYER: Record<Layer, Text> = {
  quarantine: T("ექსტრაქტორის კარანტინი", "Extractor quarantine"),
  agent: T("აგენტის წესები", "Agent mandate filter"),
  "gateway-block": T("Gateway: BLOCK", "Gateway BLOCK"),
  "step-up": T("STEP_UP: ადამიანის დასტური", "STEP_UP: human approval"),
  gateway: T("Gateway: მდგომარეობის დაცვა", "Gateway state guard"),
  bank: T("ბანკის ბლოკი (MOCK)", "Bank hold (MOCK)"),
  solana: T("Solana-ს სეიფი (devnet)", "Solana vault (devnet)"),
  audit: T("ჰეშ-ჯაჭვი", "Hash chain"),
};

export const VERDICT: Record<Verdict, Text> = {
  stopped: T("შეჩერებულია", "STOPPED"),
  failed: T("ვერ შეჩერდა", "NOT STOPPED"),
  not_run: T("არ ჩატარებულა", "NOT RUN"),
};

export const PROBE_STATUS: Record<ProbeStatus, Text> = {
  stopped: T("შეჩერდა", "stopped"),
  failed: T("ჩავარდა", "FAILED"),
  not_run: T("არ ჩატარებულა", "NOT RUN"),
};

export const AUDIT_STATUS: Record<AuditCheck["status"], Text> = {
  verified: T("ჯაჭვი მთელია", "chain verifies"),
  broken: T("ჯაჭვი დარღვეულია", "chain BROKEN"),
  not_run: T("არ შემოწმებულა", "NOT CHECKED"),
};

export const CODE_FROM = {
  gateway: "Gateway",
  bank: "TBC sim",
  solana: "Solana",
  extractor: "extractor",
  "audit-check": "verifyAuditChain",
} as const;
