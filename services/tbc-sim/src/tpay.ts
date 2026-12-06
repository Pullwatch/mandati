// SIMULATED TBC Checkout (tpay) payments on top of the mock bank. Nothing here talks to TBC.
// A preAuth maps onto a bank hold: WaitingConfirm = held, completion = capture, cancel = release.
import { z } from "zod";
import { MandateId, MerchantId, OrderId, gelToTetri, newId, tetriToGel } from "@mandati/shared";
import type { Bank, Hold } from "./bank.ts";

export const PAYMENT_STATUSES = [
  "Created", "Processing", "Succeeded", "Failed", "Expired", "WaitingConfirm",
  "CancelPaymentProcessing", "PaymentCompletionProcessing", "Returned", "PartialReturned",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const RESULT_CODES = [
  "approved", "decline_general", "decline_expired_card", "decline_suspected_fraud", "decline_restricted_card",
  "decline_invalid_card_number", "decline_not_sufficient_funds", "decline_card_not_effective", "check_with_acquirer",
] as const;
export type ResultCode = (typeof RESULT_CODES)[number];

/** Demo triggers: test card 4000000000000000 approves, 400000000000000N (N = 1..8) gives RESULT_CODES[N]. */
export const TEST_CARDS: Record<string, ResultCode> = Object.fromEntries(RESULT_CODES.map((code, i) => [`400000000000000${i}`, code]));

/** A test card wins; otherwise an amount ending in .91 ... .98 GEL gives RESULT_CODES[1..8]. */
export function resultFor(amountTetri: number, cardNumber?: string): ResultCode {
  const byCard = cardNumber === undefined ? undefined : TEST_CARDS[cardNumber];
  if (byCard) return byCard;
  const suffix = amountTetri % 100;
  return suffix >= 91 && suffix <= 98 ? RESULT_CODES[suffix - 90]! : "approved";
}

export const COMPLETION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_EXPIRATION_MINUTES = 12;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const HttpUrl = z.url({ protocol: /^https?$/ });
const Gel = z.number().nonnegative();

export const CreatePaymentBody = z
  .object({
    amount: z
      .object({ currency: z.literal("GEL"), total: Gel.positive(), subTotal: Gel.optional(), subtotal: Gel.optional(), tax: Gel.optional(), shipping: Gel.optional() })
      .strict(),
    preAuth: z.literal(true, { error: "the simulator supports preAuth: true only" }),
    returnurl: HttpUrl,
    // Real TBC calls any public URL. The simulator only calls this machine.
    callbackUrl: HttpUrl.refine((u) => LOOPBACK.has(new URL(u).hostname), { message: "the simulator only calls loopback callback URLs" }).optional(),
    methods: z.array(z.number().int()).optional(),
    /** Mandati puts the mandateId here: the mock bank needs it to enforce the cap. */
    extra: z.string().max(25).optional(),
    /** Mandati puts the merchantId here. */
    extra2: z.string().max(52).optional(),
    /** Mandati puts the orderId here. */
    merchantPaymentId: z.string().max(64).optional(),
    expirationMinutes: z.number().int().min(1).max(1440).optional(),
    language: z.enum(["KA", "EN"]).optional(),
    description: z.string().max(30).optional(),
  })
  .strict();
export type CreatePaymentBody = z.infer<typeof CreatePaymentBody>;

export const AmountBody = z.object({ amount: Gel.positive().optional() }).strict();
export const RefundAmountBody = z.object({ amount: Gel.positive() }).strict();

/** GEL decimals exist only at the TBC boundary; inside everything is integer tetri. Throws on 3+ decimals. */
export const fromGel = (gel: number): number => gelToTetri(String(gel));
export const toGel = (tetri: number): number => Number(tetriToGel(tetri));

type State = "created" | "approved" | "failed" | "expired" | "cancelled";
type Row = {
  pay_id: string; state: State; amount_tetri: number; hold_id: string | null; result_code: ResultCode | null; message: string | null;
  return_url: string; callback_url: string | null; extra: string | null; extra2: string | null; merchant_payment_id: string | null;
  expires_at: number; approved_at: number | null;
};

export type Payment = {
  payId: string; status: PaymentStatus; resultCode?: ResultCode; message?: string; amountTetri: number;
  confirmedTetri: number; returnedTetri: number; holdId?: string; returnUrl: string; callbackUrl?: string;
  extra?: string; extra2?: string; merchantPaymentId?: string;
};

export type TpayErr = { ok: false; status: 400 | 402 | 404 | 409; code: string; message: string };
export type TpayResult = { ok: true; payment: Payment } | TpayErr;
const err = (status: TpayErr["status"], code: string, message: string): TpayErr => ({ ok: false, status, code, message });

const randomHex = (n: number) => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(n))).toString("hex");

export function openTpay(bank: Bank, opts: { now?: () => Date; onChange?: (p: Payment) => void } = {}) {
  const now = opts.now ?? (() => new Date());
  const db = bank.db;
  db.exec(`CREATE TABLE IF NOT EXISTS tpay_payments (
    pay_id TEXT PRIMARY KEY, state TEXT NOT NULL, amount_tetri INTEGER NOT NULL, hold_id TEXT UNIQUE, result_code TEXT, message TEXT,
    return_url TEXT NOT NULL, callback_url TEXT, extra TEXT, extra2 TEXT, merchant_payment_id TEXT,
    expires_at INTEGER NOT NULL, approved_at INTEGER
  );`);
  const q = {
    get: db.prepare("SELECT * FROM tpay_payments WHERE pay_id = ?"),
    byHold: db.prepare("SELECT pay_id FROM tpay_payments WHERE hold_id = ?"),
    insert: db.prepare(`INSERT INTO tpay_payments (pay_id, state, amount_tetri, return_url, callback_url, extra, extra2, merchant_payment_id, expires_at)
      VALUES (?, 'created', ?, ?, ?, ?, ?, ?, ?)`),
    update: db.prepare("UPDATE tpay_payments SET state = ?, hold_id = ?, result_code = ?, message = ?, approved_at = ? WHERE pay_id = ?"),
  };

  const rowOf = (payId: string) => q.get.get(payId) as Row | undefined;
  const save = (r: Row) => q.update.run(r.state, r.hold_id, r.result_code, r.message, r.approved_at, r.pay_id);

  function view(r: Row): Payment {
    const hold: Hold | null = r.hold_id ? bank.getHold(r.hold_id) : null;
    let status: PaymentStatus = r.state === "created" ? "Created" : r.state === "expired" ? "Expired" : "Failed";
    if (r.state === "approved" && hold) {
      status =
        hold.status === "held" ? "WaitingConfirm"
        : hold.status === "released" || hold.status === "refunded" ? "Returned"
        : hold.refundedTetri > 0 ? "PartialReturned" : "Succeeded";
    }
    return {
      payId: r.pay_id,
      status,
      amountTetri: Number(r.amount_tetri),
      confirmedTetri: hold?.capturedTetri ?? 0,
      returnedTetri: hold ? (hold.status === "released" ? hold.amountTetri : hold.refundedTetri) : 0,
      returnUrl: r.return_url,
      ...(r.result_code ? { resultCode: r.result_code } : {}),
      ...(r.message ? { message: r.message } : {}),
      ...(r.hold_id ? { holdId: r.hold_id } : {}),
      ...(r.callback_url ? { callbackUrl: r.callback_url } : {}),
      ...(r.extra ? { extra: r.extra } : {}),
      ...(r.extra2 ? { extra2: r.extra2 } : {}),
      ...(r.merchant_payment_id ? { merchantPaymentId: r.merchant_payment_id } : {}),
    };
  }

  const changed = (r: Row): Payment => {
    save(r);
    const p = view(r);
    opts.onChange?.(p);
    return p;
  };

  /** Lazy expiry: unapproved payments time out; an uncompleted preAuth is released after 30 days. */
  function load(payId: string): Row | undefined {
    const r = rowOf(payId);
    if (!r) return undefined;
    const t = now().getTime();
    if (r.state === "created" && t >= Number(r.expires_at)) {
      r.state = "expired";
      changed(r);
    } else if (r.state === "approved" && r.hold_id && t > Number(r.approved_at) + COMPLETION_WINDOW_MS && bank.getHold(r.hold_id)?.status === "held") {
      bank.release(r.hold_id);
      r.state = "expired";
      r.message = "SIM: preAuth not completed within 30 days, hold released";
      changed(r);
    }
    return r;
  }

  const unknown = (payId: string) => err(404, "PAYMENT_NOT_FOUND", `unknown payment ${payId}`);
  const badState = (p: Payment, action: string) => err(409, "INVALID_STATE", `cannot ${action} a ${p.status} payment`);

  function amountOf(gel: number | undefined, fallback: number): number | TpayErr {
    if (gel === undefined) return fallback;
    try {
      return fromGel(gel);
    } catch {
      return err(400, "INVALID_AMOUNT", `amount ${gel} is not a GEL amount with at most 2 decimals`);
    }
  }

  function refund(payId: string, amount: number | undefined): TpayResult {
    const r = load(payId);
    if (!r) return unknown(payId);
    const p = view(r);
    if (p.status !== "Succeeded" && p.status !== "PartialReturned") return badState(p, "refund");
    const tetri = amountOf(amount, p.confirmedTetri - p.returnedTetri);
    if (typeof tetri !== "number") return tetri;
    const res = bank.refund(r.hold_id!, tetri, "tpay refund");
    if (!res.ok) return res;
    return { ok: true, payment: changed(r) };
  }

  return {
    byHold(holdId: string): Payment | null {
      const hit = q.byHold.get(holdId) as { pay_id: string } | undefined;
      return hit ? view(rowOf(hit.pay_id)!) : null;
    },

    get(payId: string): TpayResult {
      const r = load(payId);
      return r ? { ok: true, payment: view(r) } : unknown(payId);
    },

    create(body: CreatePaymentBody): TpayResult {
      const tetri = amountOf(body.amount.total, 0);
      if (typeof tetri !== "number") return tetri;
      const payId = `sim${randomHex(10)}`;
      const expiresAt = now().getTime() + (body.expirationMinutes ?? DEFAULT_EXPIRATION_MINUTES) * 60_000;
      q.insert.run(payId, tetri, body.returnurl, body.callbackUrl ?? null, body.extra ?? null, body.extra2 ?? null, body.merchantPaymentId ?? null, expiresAt);
      return { ok: true, payment: view(rowOf(payId)!) };
    },

    /** MOCK of the customer paying on the bank's page. This is where the mandate cap is enforced. */
    approve(payId: string, cardNumber?: string): TpayResult {
      const r = load(payId);
      if (!r) return unknown(payId);
      if (r.state !== "created") return badState(view(r), "approve");
      const decline = (code: ResultCode, message: string): TpayResult => {
        r.state = "failed";
        r.result_code = code;
        r.message = message;
        return { ok: true, payment: changed(r) };
      };
      const triggered = resultFor(Number(r.amount_tetri), cardNumber);
      if (triggered !== "approved") return decline(triggered, "SIM: decline triggered by test card or amount suffix");
      const mandate = MandateId.safeParse(r.extra);
      if (!mandate.success) return decline("decline_general", "SIM: extra holds no mandateId, so there is no cap to pay under");
      const order = OrderId.safeParse(r.merchant_payment_id);
      const merchant = MerchantId.safeParse(r.extra2);
      const held = bank.hold({
        orderId: order.success ? order.data : newId("ord"),
        mandateId: mandate.data,
        merchantId: merchant.success ? merchant.data : "tpay-unspecified",
        amountTetri: Number(r.amount_tetri),
        idempotencyKey: r.pay_id,
      });
      if (!held.ok) {
        const code = held.code === "CAP_EXCEEDED" ? "decline_not_sufficient_funds" : held.code === "CAP_EXPIRED" ? "decline_card_not_effective" : "decline_general";
        return decline(code, `SIM: ${held.code}: ${held.message}`);
      }
      r.state = "approved";
      r.hold_id = held.body.holdId;
      r.result_code = "approved";
      r.approved_at = now().getTime();
      return { ok: true, payment: changed(r) };
    },

    /** Capture all or part of a preAuth; the remainder is released. */
    complete(payId: string, amount?: number): TpayResult {
      const r = load(payId);
      if (!r) return unknown(payId);
      if (r.state === "expired") return err(409, "PREAUTH_EXPIRED", "the preAuth has expired");
      const p = view(r);
      const tetri = amountOf(amount, p.amountTetri);
      if (typeof tetri !== "number") return tetri;
      if ((p.status === "Succeeded" || p.status === "PartialReturned") && p.confirmedTetri === tetri) return { ok: true, payment: p };
      if (p.status !== "WaitingConfirm") return badState(p, "complete");
      const res = bank.capture(r.hold_id!, tetri);
      if (!res.ok) return res;
      return { ok: true, payment: changed(r) };
    },

    /** Uncompleted preAuth: full release only. Completed payment: behaves as a (partial) refund, like real TBC. */
    cancel(payId: string, amount?: number): TpayResult {
      const r = load(payId);
      if (!r) return unknown(payId);
      const p = view(r);
      if (p.status === "Succeeded" || p.status === "PartialReturned") return refund(payId, amount);
      if (p.status !== "Created" && p.status !== "WaitingConfirm") return badState(p, "cancel");
      const tetri = amountOf(amount, p.amountTetri);
      if (typeof tetri !== "number") return tetri;
      if (tetri !== p.amountTetri) return err(400, "PARTIAL_CANCEL_NOT_ALLOWED", "an uncompleted preAuth cannot be cancelled partially; complete a smaller amount instead");
      if (p.status === "Created") {
        r.state = "cancelled";
        r.message = "SIM: cancelled before approval";
      } else {
        const res = bank.release(r.hold_id!);
        if (!res.ok) return res;
      }
      return { ok: true, payment: changed(r) };
    },

    refund: (payId: string, amount: number): TpayResult => refund(payId, amount),
  };
}

export type Tpay = ReturnType<typeof openTpay>;
