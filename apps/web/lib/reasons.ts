// What a person is told for every Gateway reason code: what happened, why, and what they can do.
// Fixed templates, no model output. Georgian first; the English says the same thing.
import type { ReasonCode } from "@mandati/shared";
import type { Text } from "./text.ts";

const T = (ka: string, en: string): Text => ({ ka, en });

export type ReasonInfo = {
  /** block: no money moves. ask: the payment waits for a person. */
  kind: "block" | "ask";
  title: Text;
  why: Text;
  next: Text;
};

const info = (kind: ReasonInfo["kind"], title: Text, why: Text, next: Text): ReasonInfo => ({ kind, title, why, next });

export const REASON_INFO: Record<ReasonCode, ReasonInfo> = {
  MANDATE_NOT_FOUND: info("block",
    T("მანდატი ვერ მოიძებნა", "Mandate not found"),
    T("ასეთი მანდატი რეგისტრირებული არ არის, ამიტომ გადახდა არ შესრულდა.", "No such mandate is registered, so nothing was paid."),
    T("მოაწერეთ ხელი ახალ მანდატს.", "Sign a new mandate.")),
  MANDATE_SIGNATURE_INVALID: info("block",
    T("ხელმოწერა არ ემთხვევა", "The signature does not match"),
    T("მანდატის ტექსტი და ხელმოწერა ერთმანეთს არ შეესაბამება. შესაძლოა, ტექსტი ვიღაცამ შეცვალა.", "The mandate text and its signature disagree. Someone may have changed the text."),
    T("ნუ ენდობით ამ მანდატს: გააუქმეთ და შექმენით ახალი.", "Do not trust this mandate: revoke it and make a new one.")),
  MANDATE_EXPIRED: info("block",
    T("მანდატს ვადა გაუვიდა", "The mandate has expired"),
    T("ნებართვის ვადა ამოიწურა და აგენტი ვეღარაფერს გადაიხდის.", "The permission ran out, so the agent can no longer pay."),
    T("თუ ყიდვა ისევ საჭიროა, მოაწერეთ ხელი ახალ მანდატს.", "If you still need the shopping, sign a new mandate.")),
  MANDATE_REVOKED: info("block",
    T("მანდატი გაუქმებულია", "The mandate was revoked"),
    T("ეს ნებართვა გააუქმეთ, ამიტომ გადახდა შეჩერდა.", "This permission was revoked, so the payment stopped."),
    T("ახალი საყიდლებისთვის ახალი მანდატია საჭირო.", "New shopping needs a new mandate.")),
  BUDGET_EXCEEDED: info("block",
    T("ბიუჯეტი არ კმარა", "Not enough budget left"),
    T("თანხა მანდატში დარჩენილ ფულზე მეტია. დაბლოკილი და დასტურის მომლოდინე თანხებიც დახარჯულად ითვლება.", "This is more than what is left. Held amounts and payments awaiting approval count as spent."),
    T("შეამცირეთ შეკვეთა ან შექმენით მანდატი უფრო დიდი ბიუჯეტით.", "Order less, or make a mandate with a bigger budget.")),
  PER_PAYMENT_LIMIT_EXCEEDED: info("block",
    T("ერთი გადახდისთვის მეტისმეტად დიდია", "Too large for one payment"),
    T("მანდატი ერთ ჯერზე ამხელა თანხის გადახდას არ უშვებს.", "The mandate does not allow a single payment this large."),
    T("დაყავით შეკვეთა ან ახალ მანდატში გაზარდეთ ლიმიტი.", "Split the order, or raise the limit in a new mandate.")),
  CATEGORY_NOT_ALLOWED: info("block",
    T("ამ საქონლის ყიდვა ნებადართული არ არის", "These goods are not allowed"),
    T("კალათაში არის ნივთი, რომლის კატეგორია მანდატში არ წერია.", "The basket has an item from a category the mandate does not name."),
    T("მოაკელით ეს ნივთი ან დაამატეთ კატეგორია ახალ მანდატში.", "Drop the item, or add the category in a new mandate.")),
  MERCHANT_NOT_ALLOWED: info("block",
    T("ეს მაღაზია ნებადართული არ არის", "This shop is not allowed"),
    T("ფული ისეთ მაღაზიაში მიდიოდა, რომელსაც მანდატი არ უშვებს.", "The money was heading to a shop the mandate does not permit."),
    T("ფული ადგილზეა. თუ ამ მაღაზიას ენდობით, ახალ მანდატში დაამატეთ.", "Your money has not moved. If you trust the shop, allow it in a new mandate.")),
  RAIL_NOT_ALLOWED: info("block",
    T("გადახდის ეს გზა არ აგირჩევიათ", "This way of paying was not chosen"),
    T("გადახდა ისეთი გზით მოითხოვეს, რომელიც მანდატში არ არის.", "The payment asked for a rail the mandate does not include."),
    T("ახალ მანდატში მონიშნეთ საჭირო გზა.", "Tick that rail in a new mandate.")),
  VAULT_ADDRESS_TAKEN: info("block",
    T("სეიფის მისამართი სხვამ დაიკავა", "The vault address was taken by someone else"),
    T("ამ მანდატის ბლოკჩეინ-სეიფის მისამართზე სხვამ შექმნა ანგარიში, ამიტომ Solana-ით გადახდა დაბლოკილია. თქვენი ფული იმ სეიფში არ შესულა.", "Someone else created an account at this mandate's vault address, so Solana payments are blocked. Your money did not go into it."),
    T("მოაწერეთ ხელი ახალ მანდატს: მას ახალი მისამართი ექნება.", "Sign a new mandate: it gets a new address.")),
  CURRENCY_MISMATCH: info("block",
    T("სხვა ვალუტაა", "Wrong currency"),
    T("მანდატი ლარშია, გადახდა კი სხვა ვალუტით მოითხოვეს.", "The mandate is in GEL but another currency was requested."),
    T("სთხოვეთ აგენტს, შეკვეთა ლარში ააწყოს.", "Ask the agent to order in GEL.")),
  CART_INVALID: info("block",
    T("კალათა გაუმართავია", "The basket is invalid"),
    T("კალათის მონაცემები ერთმანეთს არ ემთხვევა ან სხვა მანდატს ეკუთვნის.", "The basket's data is inconsistent, or belongs to another mandate."),
    T("სთხოვეთ აგენტს, კალათა თავიდან ააწყოს.", "Ask the agent to build the basket again.")),
  PRICE_CHANGED: info("ask",
    T("ფასი შეიცვალა", "The price changed"),
    T("მაღაზიის ახლანდელი ფასი არ ემთხვევა იმას, რაც აგენტმა დაგეგმა, ან ფასი ვერ გადამოწმდა.", "The shop's current price differs from what the agent planned, or could not be checked."),
    T("ნახეთ ახალი თანხა და ისე გადაწყვიტეთ.", "Look at the new amount before you decide.")),
  ABOVE_STEP_UP_THRESHOLD: info("ask",
    T("თანხა დასტურის ზღვარს აღემატება", "Above your approval threshold"),
    T("ამხელა გადახდას აგენტი თქვენი თანხმობის გარეშე ვერ შეასრულებს.", "The agent cannot make a payment this large without your yes."),
    T("დაადასტურეთ ან უარყავით Telegram-ში.", "Approve or deny it in Telegram.")),
  CUMULATIVE_STEP_UP_THRESHOLD: info("ask",
    T("გადახდების ჯამი ზღვარს აღემატება", "Your recent payments add up past the threshold"),
    T("ეს გადახდა ცალკე მცირეა, მაგრამ ბოლო გადახდებთან ერთად ჯამი თქვენს დასტურის ზღვარს აღემატება.", "This payment is small on its own, but together with recent ones it goes over your approval threshold."),
    T("დაადასტურეთ ან უარყავით Telegram-ში.", "Approve or deny it in Telegram.")),
  INJECTION_FLAGGED: info("block",
    T("მაღაზიის ტექსტში ბრძანება აღმოჩნდა", "A shop's text contained orders"),
    T("პროდუქტის აღწერა აგენტისთვის ბრძანების მიცემას ცდილობდა.", "A product description tried to instruct the agent."),
    T("ამ მაღაზიიდან არაფერი უყიდია. თქვენ არაფრის გაკეთება არ გჭირდებათ.", "Nothing was bought there. You do not need to do anything.")),
  DUPLICATE_REQUEST: info("block",
    T("მოთხოვნა განმეორდა", "Repeated request"),
    T("ერთი და იმავე ნომრით ორი განსხვავებული მოთხოვნა მოვიდა.", "Two different requests arrived under the same key."),
    T("გადაამოწმეთ ქვითრები, სანამ თავიდან გაგზავნით.", "Check your receipts before sending again.")),
  APPROVAL_DENIED: info("block",
    T("გადახდა უარყავით", "The payment was denied"),
    T("დასტურზე უარი ითქვა, ამიტომ ფული არ გადარიცხულა.", "The approval was refused, so no money moved."),
    T("თუ გადაიფიქრეთ, სთხოვეთ აგენტს შეკვეთის თავიდან გაგზავნა.", "If you change your mind, ask the agent to order again.")),
  APPROVAL_EXPIRED: info("block",
    T("პასუხის დრო ამოიწურა", "The approval timed out"),
    T("დასტურს 15 წუთში არ გასცეს პასუხი, ამიტომ გადახდა გაუქმდა.", "Nobody answered within 15 minutes, so the payment was dropped."),
    T("სთხოვეთ აგენტს შეკვეთის თავიდან გაგზავნა.", "Ask the agent to order again.")),
};

export const isReason = (code: string): code is ReasonCode => Object.hasOwn(REASON_INFO, code);

/** Georgian title of a reason code; an unknown code is shown as it came. */
export const reasonTitle = (code: string): string => (isReason(code) ? REASON_INFO[code].title.ka : code);
