// Georgian UI text. Every entry keeps its English meaning; `t` falls back to it if `ka` is left empty.
// Template strings, not model output. A native speaker should proofread.
import type { Category, OrderStatus, Rail, ReasonCode } from "@mandati/shared";
import type { DraftProblem } from "./mandate.ts";
import { REASON_INFO } from "./reasons.ts";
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
  mockMandate: T("ეს მანდატი Gateway-ს არ მიუღია. ეკრანზე ნიმუშია და ფული არ გადაადგილდება.", "The Gateway never saw this mandate. The data shown is sample data and no money moves."),
  mockGatewayDown: T("Gateway ახლა მიუწვდომელია. თუ ხელს მოაწერთ, მანდატი მხოლოდ ამ ბრაუზერში შეიქმნება, ნიმუშის სახით.", "The Gateway is down. A mandate signed now exists only in this browser, as a sample."),
  mockAgent: T("აგენტი მიუწვდომელია. ქვემოთ ნიმუშია (MOCK): შეკვეთა არსად გაგზავნილა.", "The agent is down. Below is a sample: no order was sent anywhere."),
  gatewayLost: T("Gateway-სთან კავშირი გაწყდა. ხედავთ ბოლოს მიღებულ მონაცემებს.", "Cannot reach the Gateway. Showing the last data received."),
  retryNewLive: T("Gateway კვლავ მუშაობს. ნამდვილი მანდატისთვის ხელი თავიდან მოაწერეთ.", "The Gateway is back. Sign again to create a live mandate."),

  mandateHeading: T("აგენტს ნებართვა მიეცით და არა საფულე", "Give the agent permission, not your wallet"),
  mandateLead: T("თქვენ წყვეტთ, რამდენის და რისი ყიდვა შეუძლია. ამ საზღვრებს ჯერ Gateway ამოწმებს, შემდეგ კი ბანკი ან ბლოკჩეინი.", "You decide how much and what it may buy. The Gateway checks these limits, and then the bank or the chain does too."),
  name: T("ვისი სახელით", "In whose name"),
  budget: T("საერთო ბიუჯეტი", "Total budget"),
  stepUp: T("დასტურის ზღვარი", "Approval threshold"),
  rulerAuto: T("აგენტი თავად იხდის", "pays by itself"),
  rulerAsk: T("ჯერ თქვენ გეკითხებათ", "asks you"),
  categories: T("რისი ყიდვა შეუძლია", "What it may buy"),
  expiry: T("რამდენ ხანს მოქმედებს", "Valid for"),
  rails: T("გადახდის გზა", "Payment rails"),
  note: T("შენიშვნა (სურვილისამებრ)", "Note (optional)"),
  notePlaceholder: T("წამლები და საკვები დედისთვის", "Medicine and food for mum"),
  sign: T("ვაწერ ხელს", "Sign"),
  signing: T("ხელმოწერა…", "Signing…"),
  signHint: T("ხელმოწერის გასაღები ამ ბრაუზერში იქმნება და არსად იგზავნება.", "The key is made in this browser and never sent."),
  noEd25519: T("ეს ბრაუზერი Ed25519 ხელმოწერას ვერ აკეთებს. გახსენით Chrome-ის ახალ ვერსიაში, localhost-ზე ან HTTPS-ით.", "This browser cannot sign with Ed25519. Use a recent Chrome over localhost or HTTPS."),

  signedBy: T("ხელს აწერს", "Signed by"),
  active: T("მოქმედია", "Active"),
  revoked: T("გაუქმებულია", "Revoked"),
  expired: T("ვადაგასულია", "Expired"),
  validUntil: T("მოქმედებს", "Valid until"),
  fingerprint: T("მანდატის ანაბეჭდი", "Mandate fingerprint"),
  left: T("დარჩა", "Left"),
  spent: T("დაიხარჯა", "Spent"),
  held: T("დაბლოკილია", "On hold"),
  of: T("ბიუჯეტიდან", "of budget"),
  goShop: T("დაავალეთ აგენტს", "Give the agent a task"),
  newMandate: T("ახალი მანდატი", "New mandate"),
  newMandateWarn: T("ახალი მანდატისთვის ჯერ ეს უნდა გააუქმოთ.", "Revoke this one before making a new mandate."),
  revoke: T("მანდატის გაუქმება", "Revoke mandate"),
  revokeAsk: T("გავაუქმოთ? აგენტი ვეღარაფერს გადაიხდის. ამ ნაბიჯს უკან ვეღარ დააბრუნებთ.", "Revoke? The agent can no longer pay. This cannot be undone."),
  revokeYes: T("დიახ, გაუქმდეს", "Yes, revoke"),
  cancel: T("არა, დარჩეს", "Keep it"),
  revoking: T("უქმდება…", "Revoking…"),

  shopHeading: T("რა ვიყიდოთ?", "What should I buy?"),
  shopLead: T("დაწერეთ ისე, როგორც ახლობელს მისწერდით.", "Write it as you would to a relative."),
  requestLabel: T("თქვენი თხოვნა", "Your request"),
  requestExample: T("დედას უყიდე პარაცეტამოლი, D ვიტამინი, წნევის აპარატი, პური, რძე და იმერული ყველი", "Buy mum paracetamol, vitamin D, a blood pressure monitor, bread, milk and Imeretian cheese"),
  useExample: T("მაგალითის ჩასმა", "Use the example"),
  send: T("გადაეცით აგენტს", "Hand to the agent"),
  sending: T("იგზავნება…", "Sending…"),
  needMandate: T("ჯერ მანდატია საჭირო. მოაწერეთ ხელი და აგენტი საქმეს შეუდგება.", "A mandate is needed first."),
  needActive: T("მანდატი აღარ მოქმედებს, ამიტომ ახალ შეკვეთას ვერ გააგზავნით.", "This mandate is no longer active."),
  makeMandate: T("მანდატის შექმნა", "Create a mandate"),
  flagsTitle: T("მაღაზიის ტექსტში საეჭვო რამ აღმოჩნდა", "Suspicious shop text found"),
  flagsLead: T("აღწერაში აგენტისთვის განკუთვნილი ფარული ბრძანება იყო. ასეთი შეთავაზება აგენტს არ უყიდია.", "A description hid an instruction meant for the agent. The agent did not buy that offer."),
  emptyCarts: T("მანდატის ფარგლებში საყიდელი ვერაფერი მოიძებნა. სცადეთ თხოვნა სხვანაირად დაწეროთ.", "Nothing to buy within the mandate. Try wording the request differently."),
  agentLog: T("აგენტის ჩანაწერები (ინგლისურად)", "Agent log (in English)"),
  total: T("ჯამი", "Total"),
  telegramWait: T("შეკვეთა დასტურს ელოდება. მოთხოვნა დამდასტურებელ ბოტს გაეგზავნა.", "The order is waiting for approval. The request went to the approver bot."),
  mockWait: T("MOCK: Telegram-ში არაფერი გაგზავნილა. პასუხი აირჩიეთ აქ.", "Mock: nothing was sent to Telegram. Answer here."),
  mockApprove: T("MOCK: დადასტურება", "Mock: approve"),
  mockDeny: T("MOCK: უარყოფა", "Mock: deny"),
  runLost: T("აგენტს ეს შეკვეთა აღარ ახსოვს. გაგზავნეთ თავიდან.", "The agent no longer knows this run. Send it again."),

  ordersHeading: T("დასტურები და ქვითრები", "Approvals and receipts"),
  noOrders: T("შეკვეთა ჯერ არ გქონიათ.", "No orders yet."),
  waiting: T("თქვენს პასუხს ელოდება", "Waiting for your approval"),
  history: T("ყველა შეკვეთა", "All orders"),
  answerBy: T("უპასუხეთ Telegram-ში ამ დრომდე:", "Answer in Telegram by:"),
  bankHold: T("ბანკში დაბლოკილი თანხა", "Bank hold"),
  bankSim: T("TBC სიმულატორი", "TBC simulator"),
  solanaTx: T("ტრანზაქცია Solana Explorer-ში", "Transaction on Solana Explorer"),
  vault: T("Solana-ს სეიფი Explorer-ში", "Vault on Solana Explorer"),
  auditTitle: T("ჟურნალის შემოწმება", "Audit log check"),
  auditLead: T("ყოველი ნაბიჯი ჯაჭვურად იწერება და თქვენს ხელმოწერილ მანდატს უკავშირდება.", "Every step is hash-chained to your signed mandate."),
  verify: T("ჯაჭვის შემოწმება", "Verify the chain"),
  verifying: T("მოწმდება…", "Checking…"),
  auditOk: T("ჯაჭვი მთელია", "The chain is intact"),
  auditBad: T("ჯაჭვი დარღვეულია", "The chain is broken"),
  auditMock: T("MOCK: ჯაჭვი ბრაუზერში აიგო და შემოწმდა, არა Gateway-ში.", "Mock: built and checked in the browser, not by the Gateway."),
  entry: T("ჩანაწერი", "entry"),

  failed: T("ვერ შესრულდა", "That did not work"),
  helpDown: T("სერვისი არ პასუხობს. შეამოწმეთ, გაშვებულია თუ არა, და სცადეთ თავიდან.", "The service is not answering. Check that it is running and try again."),
  helpRefused: T("სერვისმა მოთხოვნაზე უარი თქვა. დეტალი ქვემოთ წერია.", "The service refused the request. The detail is below."),
  helpShape: T("სერვისმა გაუგებარი პასუხი გამოგზავნა, ამიტომ არაფერს ვაჩვენებთ.", "The service sent an answer we cannot read, so nothing is shown."),
  retry: T("თავიდან ცდა", "Try again"),
  staleTitle: T("ეს მანდატი წინა სესიიდანაა", "This mandate is from an earlier session"),
  staleBody: T("სისტემა თავიდან ჩაირთო და ამ მანდატს აღარ იცნობს. ფული არ გადაადგილებულა. დაიწყეთ ახალი მანდატით.", "The system was restarted and no longer knows this mandate. No money moved. Start a new mandate."),
  staleReset: T("ახალი მანდატის შექმნა", "Start a new mandate"),
  noRun: T("აგენტისთვის დავალება ჯერ არ მიგიციათ. პასუხი აქ გამოჩნდება.", "You have not given the agent a task yet. The result will appear here."),
  crashed: T("გვერდზე შეცდომა მოხდა. შეკვეთების მდგომარეობა შეამოწმეთ ქვითრებში.", "This page hit an error. Check the state of your orders under Receipts."),
  notFound: T("ასეთი გვერდი არ არსებობს.", "There is no such page."),
  home: T("მთავარ გვერდზე", "Go to the start"),
  railFailed: T("გადახდის რელსმა უარი თქვა და ფული არ გადარიცხულა. მიზეზი ჩანს „მტკიცებულების“ გვერდზე.", "The payment rail refused, so no money moved. The Proof page shows why."),
  seeProof: T("მტკიცებულების ნახვა", "See the proof"),
  vaultOnProof: T("Solana-ს სეიფი და ქვითრები", "Solana vault and receipts"),
} satisfies Record<string, Text>;

/** Receipts table column headers. */
export const TABLE = {
  shop: T("მაღაზია", "Shop"),
  items: T("კალათა", "Items"),
  amount: T("თანხა", "Amount"),
  decision: T("გადაწყვეტილება", "Decision"),
  status: T("სტატუსი", "Status"),
  time: T("დრო", "Time"),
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

/** Short titles; the full explanation of each code is in reasons.ts. */
export const REASON = Object.fromEntries(Object.entries(REASON_INFO).map(([code, r]) => [code, r.title])) as Record<ReasonCode, Text>;

// Spelled out here: some browsers ship no ka-GE date data and silently answer in English.
const MONTHS = ["იანვარი", "თებერვალი", "მარტი", "აპრილი", "მაისი", "ივნისი", "ივლისი", "აგვისტო", "სექტემბერი", "ოქტომბერი", "ნოემბერი", "დეკემბერი"];
export function formatWhen(iso: string): string {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}
