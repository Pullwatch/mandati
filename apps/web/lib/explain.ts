// "Why am I being asked?": a fixed-template explanation of one waiting payment, from the signed mandate
// and the Gateway's reason codes. No model output, no shop text.
import { formatGel } from "@mandati/shared";
import type { IntentMandate } from "@mandati/shared";
import { readFamily } from "./family.ts";
import { REASON_INFO, isReason } from "./reasons.ts";
import { shopName } from "./text.ts";
import type { Text } from "./text.ts";

const T = (ka: string, en: string): Text => ({ ka, en });

export const ASK = {
  heading: T("რატომ მეკითხებიან?", "Why am I being asked?"),
  forWhom: T("მიმღები", "For"),
  yesHead: T("თუ დაადასტურებთ", "If you approve"),
  yes: T("Gateway ყველა წესს კიდევ ერთხელ შეამოწმებს და მხოლოდ ამის შემდეგ გადაიხდის.", "The Gateway checks every rule once more, and only then pays."),
  noHead: T("თუ უარს იტყვით", "If you deny"),
  no: T("ფული არ გადაირიცხება და შეკვეთა გაუქმდება.", "No money moves and the order is cancelled."),
  silence: T("თუ არ უპასუხებთ, შეკვეთა ვადის გასვლისას თავისით გაუქმდება.", "If you do not answer, the order is dropped when the time runs out."),
  unknown: T("Gateway-მ ამ გადახდაზე დასტური მოითხოვა.", "The Gateway asked for approval of this payment."),
} satisfies Record<string, Text>;

export type Explanation = { amount: string; shop: string; recipient: string | null; points: Text[] };

export function explainAsk(mandate: IntentMandate, order: { amountTetri: number; merchantId: string }, reasons: readonly string[]): Explanation {
  const points: Text[] = reasons.map((code) => {
    if (code === "ABOVE_STEP_UP_THRESHOLD" && order.amountTetri > mandate.stepUpAboveTetri) {
      const limit = formatGel(mandate.stepUpAboveTetri);
      const over = formatGel(order.amountTetri - mandate.stepUpAboveTetri);
      return T(
        `თქვენ თვითონ დააწესეთ ზღვარი: ${limit}. ეს გადახდა მასზე მეტია (სხვაობა ${over}).`,
        `You set the threshold yourself: ${limit}. This payment is ${over} above it.`,
      );
    }
    if (code === "CUMULATIVE_STEP_UP_THRESHOLD") {
      const limit = formatGel(mandate.stepUpAboveTetri);
      return T(
        `თქვენ თვითონ დააწესეთ ზღვარი: ${limit}. ბოლო გადახდებთან ერთად ჯამი მას აღემატება, ამიტომ დაყოფილი შესყიდვაც თქვენს დასტურს საჭიროებს.`,
        `You set the threshold yourself: ${limit}. With your recent payments the total goes over it, so a split purchase needs your yes too.`,
      );
    }
    return isReason(code) ? REASON_INFO[code].why : T(code, code);
  });
  const family = readFamily(mandate.note);
  return {
    amount: formatGel(order.amountTetri),
    shop: shopName(order.merchantId),
    recipient: family ? family.recipient : null,
    points: points.length ? points : [ASK.unknown],
  };
}
