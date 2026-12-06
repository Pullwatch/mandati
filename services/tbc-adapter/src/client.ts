// HTTP client for the TBC Checkout (tpay) shapes, shared by sim and tbc modes so the swap is configuration.
// Never log requests here: they carry credentials.
import { z } from "zod";
import { MandateId, MerchantId, OrderId, PositiveTetri, gelToTetri, tetriToGel } from "@mandati/shared";
import { TbcError } from "./types.ts";
import type { Payment, PreAuthInput, TbcMode, TbcRail } from "./types.ts";

export type Credentials = { clientId: string; clientSecret: string; apiKey: string };
export type ClientOptions = { mode: TbcMode; baseUrl: string; credentials: Credentials; fetch?: typeof fetch; now?: () => Date };

const toGel = (tetri: number) => Number(tetriToGel(tetri));
const fromGel = (gel: number) => gelToTetri(String(gel));

// Real responses carry more fields than we use; unknown ones are ignored.
const TokenResponse = z.object({ access_token: z.string().min(1), expires_in: z.coerce.number().positive() });
const Status = z.enum([
  "Created", "Processing", "Succeeded", "Failed", "Expired", "WaitingConfirm",
  "CancelPaymentProcessing", "PaymentCompletionProcessing", "Returned", "PartialReturned",
]);
const PaymentResponse = z.object({
  payId: z.string().min(1),
  status: Status,
  amount: z.number().nonnegative(),
  confirmedAmount: z.number().nonnegative().nullish(),
  returnedAmount: z.number().nonnegative().nullish(),
  resultCode: z.string().nullish(),
  links: z.array(z.object({ uri: z.string(), rel: z.string() })).nullish(),
});

const PreAuth = z.object({
  orderId: OrderId,
  // TBC's `extra` field holds at most 25 characters.
  mandateId: MandateId.max(25),
  merchantId: MerchantId,
  amountTetri: PositiveTetri,
  returnUrl: z.url(),
  callbackUrl: z.url().optional(),
});

export function createTpayRail(opts: ClientOptions): TbcRail {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? (() => new Date());
  const base = opts.baseUrl.replace(/\/$/, "");
  const creds = opts.credentials;
  let token: { value: string; expiresAt: number } | undefined;

  async function send(path: string, init: RequestInit): Promise<{ status: number; json: any }> {
    let res: Response;
    try {
      // redirect: "error" keeps the credential headers from following a redirect elsewhere.
      res = await doFetch(`${base}${path}`, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new TbcError(502, "BANK_UNREACHABLE", `bank unreachable for ${init.method} ${path}`);
    }
    return { status: res.status, json: await res.json().catch(() => null) };
  }

  function failure(status: number, json: any, what: string): TbcError {
    // Only short code-like values are copied from the bank: free text could echo what we sent.
    const safe = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(v) ? v : undefined);
    const code = safe(json?.error?.code) ?? safe(json?.code) ?? "BANK_ERROR";
    return new TbcError(status, code, `bank answered ${status} ${code} for ${what}`, safe(json?.resultCode));
  }

  async function accessToken(): Promise<string> {
    if (token && now().getTime() < token.expiresAt) return token.value;
    const { status, json } = await send("/v1/tpay/access-token", {
      method: "POST",
      headers: { apikey: creds.apiKey, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: creds.clientId, client_secret: creds.clientSecret }).toString(),
    });
    const parsed = TokenResponse.safeParse(json);
    if (status >= 300 || !parsed.success) throw new TbcError(status >= 300 ? status : 502, "BANK_AUTH_FAILED", `bank refused the access token request (${status})`);
    // Renew a minute early.
    token = { value: parsed.data.access_token, expiresAt: now().getTime() + (parsed.data.expires_in - 60) * 1000 };
    return token.value;
  }

  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { apikey: creds.apiKey, authorization: `Bearer ${await accessToken()}` };
      if (body !== undefined) headers["content-type"] = "application/json";
      const { status, json } = await send(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (status === 401 && attempt === 0) {
        token = undefined; // e.g. the simulator restarted: tokens live in its memory
        continue;
      }
      if (status >= 300) throw failure(status, json, `${method} ${path}`);
      return json;
    }
  }

  const pathOf = (payId: string, action = "") => `/v1/tpay/payments/${encodeURIComponent(payId)}${action}`;

  async function status(payId: string): Promise<Payment> {
    const parsed = PaymentResponse.safeParse(await call("GET", pathOf(payId)));
    if (!parsed.success) throw new TbcError(502, "BANK_BAD_RESPONSE", `unexpected payment shape for ${payId}`);
    const p = parsed.data;
    const approvalUrl = p.links?.find((l) => l.rel === "approval_url")?.uri;
    return {
      payId: p.payId,
      status: p.status,
      amountTetri: fromGel(p.amount),
      confirmedTetri: fromGel(p.confirmedAmount ?? 0),
      returnedTetri: fromGel(p.returnedAmount ?? 0),
      ...(p.resultCode ? { resultCode: p.resultCode } : {}),
      ...(approvalUrl && p.status === "Created" ? { approvalUrl } : {}),
    };
  }

  // Action responses differ per endpoint in the real API, so the state is always re-read with GET.
  async function act(payId: string, action: "/completion" | "/cancel", amountTetri?: number): Promise<Payment> {
    await call("POST", pathOf(payId, action), amountTetri === undefined ? {} : { amount: toGel(amountTetri) });
    return status(payId);
  }

  const wrongState = (p: Payment, action: string) => new TbcError(409, "INVALID_STATE", `cannot ${action} a ${p.status} payment`);

  return {
    mode: opts.mode,
    status,

    async createPreAuth(input: PreAuthInput) {
      const i = PreAuth.parse(input);
      const created = z.object({ payId: z.string().min(1) }).safeParse(
        await call("POST", "/v1/tpay/payments", {
          amount: { currency: "GEL", total: toGel(i.amountTetri) },
          preAuth: true,
          returnurl: i.returnUrl,
          ...(i.callbackUrl ? { callbackUrl: i.callbackUrl } : {}),
          methods: [5],
          extra: i.mandateId,
          extra2: i.merchantId,
          merchantPaymentId: i.orderId,
        }),
      );
      if (!created.success) throw new TbcError(502, "BANK_BAD_RESPONSE", "payment was created without a payId");
      return status(created.data.payId);
    },

    complete: (payId, amountTetri) => act(payId, "/completion", amountTetri),

    async cancel(payId) {
      const p = await status(payId);
      if (p.status !== "Created" && p.status !== "WaitingConfirm") throw wrongState(p, "cancel");
      return act(payId, "/cancel");
    },

    // The public TBC docs have no separate refund call: a completed payment is refunded through /cancel with an amount.
    async refund(payId, amountTetri) {
      PositiveTetri.parse(amountTetri);
      const p = await status(payId);
      if (p.status !== "Succeeded" && p.status !== "PartialReturned") throw wrongState(p, "refund");
      return act(payId, "/cancel", amountTetri);
    },
  };
}
