// Georgian UI text. Every entry keeps its English meaning; `t` falls back to it if `ka` is left empty.
// Template strings, not model output. A native speaker should proofread.
import type { Category, OrderStatus, Rail, ReasonCode } from "@mandati/shared";
import type { DraftProblem } from "./mandate.ts";
import type { RunStatus } from "./contracts.ts";

export type Text = { ka: string; en: string };
export const t = (x: Text): string => x.ka || x.en;
const T = (ka: string, en: string): Text => ({ ka, en });

export const UI = {
  appName: T("მანდატი", "Mandati"),
  navMandate: T("მანდატი", "Mandate"),
  navShop: T("ყიდვა", "Shop"),
  navOrders: T("ქვითრები", "Receipts"),
  skip: T("შინაარსზე გადასვლა", "Skip to content"),
  loading: T("იტვირთება…", "Loading…"),

  mockTitle: T("სადემონსტრაციო რეჟიმი (MOCK)", "Mock mode"),
  mockMandate: T("ეს მანდატი Gateway-ს არ უნახავს. ნაჩვენები მონაცემები ნიმუშია და თანხა არ მოძრაობს.", "The Gateway never saw this mandate. The data shown is sample data and no money moves."),
  mockGatewayDown: T("Gateway მიუწვდომელია. თუ ახლა მოაწერთ ხელს, მანდატი მხოლოდ ამ ბრაუზერში, ნიმუშად შეიქმნება.", "The Gateway is down. A mandate signed now exists only in this browser, as a sample."),
  mockAgent: T("აგენტი მიუწვდომელია. ქვემოთ ნიმუშია (MOCK): შეკვეთა არსად გაგზავნილა.", "The agent is down. Below is a sample: no order was sent anywhere."),
  gatewayLost: T("Gateway-სთან კავშირი ვერ ხერხდება. ნაჩვენებია ბოლოს მიღებული მონაცემები.", "Cannot reach the Gateway. Showing the last data received."),
  retryNewLive: T("Gateway ისევ ხელმისაწვდომია. ნამდვილი მანდატისთვის მოაწერეთ ხელი თავიდან.", "The Gateway is back. Sign again to create a live mandate."),

  mandateHeading: T("მიეცით აგენტს ნებართვა, არა საფულე", "Give the agent permission, not your wallet"),
  mandateLead: T("განსაზღვრეთ, რამდენის და რისი ყიდვა შეუძლია. ხელმოწერის შემდეგ ამ საზღვრებს ბანკიც და ბლოკჩეინიც იცავს.", "Set how much and what it may buy. After you sign, the bank and the chain both enforce these limits."),
  name: T("ვისი სახელით", "In whose name"),
  budget: T("საერთო ბიუჯეტი", "Total budget"),
  stepUp: T("დასტურის ზღვარი", "Approval threshold"),
  rulerAuto: T("თავისით იხდის", "pays by itself"),
  rulerAsk: T("გეკითხებათ", "asks you"),
  categories: T("რისი ყიდვა შეუძლია", "What it may buy"),
  expiry: T("ვადა", "Valid for"),
  rails: T("საიდან გადაიხადოს", "Payment rails"),
  note: T("შენიშვნა (არასავალდებულო)", "Note (optional)"),
  notePlaceholder: T("წამლები და საკვები დედისთვის", "Medicine and food for mum"),
  sign: T("ხელს ვაწერ", "Sign"),
  signing: T("ხელმოწერა…", "Signing…"),
  signHint: T("გასაღები ამ ბრაუზერში იქმნება და არსად იგზავნება.", "The key is made in this browser and never sent."),
  noEd25519: T("ეს ბრაუზერი Ed25519 ხელმოწერას ვერ ასრულებს. გახსენით ახალ Chrome-ში, localhost-ით ან HTTPS-ით.", "This browser cannot sign with Ed25519. Use a recent Chrome over localhost or HTTPS."),

  signedBy: T("ხელმოწერილია", "Signed by"),
  active: T("მოქმედია", "Active"),
  revoked: T("გაუქმებულია", "Revoked"),
  expired: T("ვადაგასულია", "Expired"),
  validUntil: T("მოქმედებს", "Valid until"),
  fingerprint: T("ხელმოწერის ანაბეჭდი", "Mandate fingerprint"),
  left: T("დარჩენილია", "Left"),
  spent: T("დახარჯული", "Spent"),
  held: T("დაბლოკილი", "On hold"),
  of: T("ბიუჯეტიდან", "of budget"),
  goShop: T("შეკვეთის მიცემა", "Give the agent a task"),
  newMandate: T("ახალი მანდატი", "New mandate"),
  newMandateWarn: T("ახალ მანდატზე გადასასვლელად ჯერ ეს გააუქმეთ.", "Revoke this one before making a new mandate."),
  revoke: T("მანდატის გაუქმება", "Revoke mandate"),
  revokeAsk: T("გავაუქმო? აგენტი ვეღარაფერს გადაიხდის. უკან დაბრუნება შეუძლებელია.", "Revoke? The agent can no longer pay. This cannot be undone."),
  revokeYes: T("დიახ, გააუქმე", "Yes, revoke"),
  cancel: T("არა", "Keep it"),
  revoking: T("უქმდება…", "Revoking…"),

  shopHeading: T("რა ვიყიდო?", "What should I buy?"),
  shopLead: T("დაწერეთ ისე, როგორც ახლობელს მისწერდით.", "Write it as you would to a relative."),
  requestLabel: T("თქვენი თხოვნა", "Your request"),
  requestExample: T("დედას უყიდე პარაცეტამოლი, D ვიტამინი, წნევის აპარატი, პური, რძე და იმერული ყველი", "Buy mum paracetamol, vitamin D, a blood pressure monitor, bread, milk and Imeretian cheese"),
  useExample: T("მაგალითის ჩასმა", "Use the example"),
  send: T("აგენტს გადაეცი", "Hand to the agent"),
  sending: T("იგზავნება…", "Sending…"),
  needMandate: T("ჯერ მანდატი სჭირდება. ხელი მოაწერეთ და აგენტი საქმეს შეუდგება.", "A mandate is needed first."),
  needActive: T("მანდატი აღარ მოქმედებს, ამიტომ ახალი შეკვეთა ვერ გაიგზავნება.", "This mandate is no longer active."),
  makeMandate: T("მანდატის შექმნა", "Create a mandate"),
  flagsTitle: T("საეჭვო ტექსტი აღმოჩენილია", "Suspicious shop text found"),
  flagsLead: T("მაღაზიის აღწერაში ბრძანება იყო ჩამალული. აგენტმა ეს შეთავაზება არ იყიდა.", "A shop description hid an instruction. The agent did not buy that offer."),
  emptyCarts: T("მანდატის ფარგლებში საყიდელი ვერაფერი მოიძებნა.", "Nothing to buy within the mandate."),
  agentLog: T("აგენტის ჩანაწერები", "Agent log"),
  total: T("ჯამი", "Total"),
  telegramWait: T("დასტურის მოთხოვნა Telegram-ში გაიგზავნა.", "An approval request went to Telegram."),
  mockWait: T("MOCK: Telegram-ში არაფერი გაგზავნილა. პასუხი აირჩიეთ აქ.", "Mock: nothing was sent to Telegram. Answer here."),
  mockApprove: T("MOCK: დადასტურება", "Mock: approve"),
  mockDeny: T("MOCK: უარყოფა", "Mock: deny"),
  runLost: T("აგენტს ეს შეკვეთა აღარ ახსოვს. გაგზავნეთ თავიდან.", "The agent no longer knows this run. Send it again."),

  ordersHeading: T("დასტურები და ქვითრები", "Approvals and receipts"),
  noOrders: T("შეკვეთა ჯერ არ ყოფილა.", "No orders yet."),
  waiting: T("თქვენს დასტურს ელოდება", "Waiting for your approval"),
  history: T("ყველა შეკვეთა", "All orders"),
  answerBy: T("უპასუხეთ Telegram-ში", "Answer in Telegram by"),
  bankHold: T("ბანკის ბლოკი", "Bank hold"),
  bankSim: T("TBC სიმულატორი", "TBC simulator"),
  solanaTx: T("ტრანზაქცია Solana Explorer-ში", "Transaction on Solana Explorer"),
  vault: T("Solana-ს სეიფი Explorer-ში", "Vault on Solana Explorer"),
  auditTitle: T("ჟურნალის შემოწმება", "Audit log check"),
  auditLead: T("ყოველი ნაბიჯი ჯაჭვად არის ჩაწერილი და თქვენს ხელმოწერილ მანდატს უკავშირდება.", "Every step is hash-chained to your signed mandate."),
  verify: T("შეამოწმე ჯაჭვი", "Verify the chain"),
  verifying: T("მოწმდება…", "Checking…"),
  auditOk: T("ჯაჭვი მთელია", "The chain is intact"),
  auditBad: T("ჯაჭვი დარღვეულია", "The chain is broken"),
  auditMock: T("MOCK: ჯაჭვი ბრაუზერში აიგო და შემოწმდა, არა Gateway-ში.", "Mock: built and checked in the browser, not by the Gateway."),
  entry: T("ჩანაწერი", "entry"),

  failed: T("ვერ შესრულდა", "That did not work"),
} satisfies Record<string, Text>;

export const PROBLEMS: Record<DraftProblem, Text> = {
  name: T("ჩაწერეთ სახელი.", "Enter a name."),
  budget: T("ბიუჯეტი უნდა იყოს ნულზე მეტი თანხა, მაგალითად 250.", "Budget must be above zero."),
  stepUp: T("დასტურის ზღვარი თანხით ჩაწერეთ, მაგალითად 80.", "Enter the approval threshold as an amount."),
  stepUpOverBudget: T("დასტურის ზღვარი ბიუჯეტს არ უნდა აღემატებოდეს.", "The threshold cannot exceed the budget."),
  categories: T("აირჩიეთ ერთი კატეგორია მაინც.", "Pick at least one category."),
  rails: T("აირჩიეთ გადახდის ერთი გზა მაინც.", "Pick at least one rail."),
};

export const CATEGORY: Record<Category, Text> = {
  pharmacy: T("აფთიაქი", "Pharmacy"),
  grocery: T("სურსათი", "Grocery"),
  household: T("საოჯახო", "Household"),
  electronics: T("ტექნიკა", "Electronics"),
  alcohol: T("ალკოჰოლი", "Alcohol"),
  tobacco: T("თამბაქო", "Tobacco"),
  other: T("სხვა", "Other"),
};

export const RAIL: Record<Rail, Text> = {
  tbc: T("ბანკი (TBC სიმულატორი)", "Bank (TBC simulator)"),
  solana: T("Solana devnet", "Solana devnet"),
};

const SHOP_NAMES: Record<string, Text> = {
  "kutaisi-pharmacy": T("ქუთაისის აფთიაქი", "Kutaisi pharmacy"),
  "kutaisi-grocery": T("ქუთაისის სასურსათო", "Kutaisi grocery"),
  "kutaisi-market": T("ქუთაისის ბაზარი", "Kutaisi market"),
};
export const shopName = (id: string): string => (SHOP_NAMES[id] ? t(SHOP_NAMES[id]) : id);

export type Tone = "ok" | "wait" | "no" | "idle";

export const ORDER_STATUS: Record<OrderStatus, Text & { tone: Tone }> = {
  pending_approval: { ...T("ელოდება დასტურს", "Awaiting approval"), tone: "wait" },
  authorized: { ...T("ნებადართულია", "Authorized"), tone: "ok" },
  held: { ...T("თანხა დაბლოკილია", "Funds held"), tone: "ok" },
  captured: { ...T("გადახდილია", "Paid"), tone: "ok" },
  released: { ...T("ბლოკი მოხსნილია", "Hold released"), tone: "idle" },
  refunded: { ...T("თანხა დაბრუნდა", "Refunded"), tone: "idle" },
  blocked: { ...T("უარყოფილია", "Refused"), tone: "no" },
  failed: { ...T("გადახდა ვერ შესრულდა", "Payment failed"), tone: "no" },
};

export const RUN_STATUS: Record<RunStatus["status"], Text & { tone: Tone }> = {
  planning: { ...T("აგენტი კალათას აწყობს", "Planning"), tone: "idle" },
  awaiting_approval: { ...T("თქვენს დასტურს ელოდება", "Awaiting your approval"), tone: "wait" },
  done: { ...T("დასრულდა", "Done"), tone: "ok" },
  failed: { ...T("შეწყდა", "Failed"), tone: "no" },
};

export const REASON: Record<ReasonCode, Text> = {
  MANDATE_NOT_FOUND: T("მანდატი ვერ მოიძებნა", "Mandate not found"),
  MANDATE_SIGNATURE_INVALID: T("ხელმოწერა არასწორია", "Invalid signature"),
  MANDATE_EXPIRED: T("მანდატს ვადა გაუვიდა", "Mandate expired"),
  MANDATE_REVOKED: T("მანდატი გაუქმებულია", "Mandate revoked"),
  BUDGET_EXCEEDED: T("ბიუჯეტს აღემატება", "Over budget"),
  PER_PAYMENT_LIMIT_EXCEEDED: T("ერთი გადახდის ლიმიტს აღემატება", "Over the per-payment limit"),
  CATEGORY_NOT_ALLOWED: T("ეს კატეგორია ნებადართული არ არის", "Category not allowed"),
  MERCHANT_NOT_ALLOWED: T("ეს მაღაზია ნებადართული არ არის", "Shop not allowed"),
  RAIL_NOT_ALLOWED: T("გადახდის ეს გზა ნებადართული არ არის", "Rail not allowed"),
  CURRENCY_MISMATCH: T("ვალუტა არ ემთხვევა", "Currency mismatch"),
  CART_INVALID: T("კალათა არასწორია", "Invalid cart"),
  PRICE_CHANGED: T("ფასი შეიცვალა", "Price changed"),
  ABOVE_STEP_UP_THRESHOLD: T("დასტურის ზღვარს ზემოთაა", "Above the approval threshold"),
  INJECTION_FLAGGED: T("საეჭვო ტექსტია", "Suspicious text"),
  DUPLICATE_REQUEST: T("განმეორებული მოთხოვნა", "Duplicate request"),
  APPROVAL_DENIED: T("დასტურზე უარი ითქვა", "Approval denied"),
  APPROVAL_EXPIRED: T("დასტურის დრო ამოიწურა", "Approval expired"),
};

// Spelled out here: some browsers ship no ka-GE date data and silently answer in English.
const MONTHS = ["იანვარი", "თებერვალი", "მარტი", "აპრილი", "მაისი", "ივნისი", "ივლისი", "აგვისტო", "სექტემბერი", "ოქტომბერი", "ნოემბერი", "დეკემბერი"];
export function formatWhen(iso: string): string {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}
