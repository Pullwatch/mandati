// The one bank interface Mandati code uses. Money is integer tetri here; GEL decimals live only in client.ts.

export type PaymentStatus =
  | "Created" | "Processing" | "Succeeded" | "Failed" | "Expired" | "WaitingConfirm"
  | "CancelPaymentProcessing" | "PaymentCompletionProcessing" | "Returned" | "PartialReturned";

export type TbcMode = "sim" | "tbc";

export type PreAuthInput = {
  orderId: string;
  mandateId: string;
  merchantId: string;
  amountTetri: number;
  returnUrl: string;
  callbackUrl?: string;
};

export type Payment = {
  payId: string;
  status: PaymentStatus;
  /** Bank result code, e.g. "approved" or "decline_not_sufficient_funds". */
  resultCode?: string;
  amountTetri: number;
  confirmedTetri: number;
  returnedTetri: number;
  /** Where the customer approves the payment, while the status is Created. */
  approvalUrl?: string;
};

export interface TbcRail {
  readonly mode: TbcMode;
  createPreAuth(input: PreAuthInput): Promise<Payment>;
  status(payId: string): Promise<Payment>;
  /** Capture a preAuth; omit the amount to capture all of it. The remainder is released. */
  complete(payId: string, amountTetri?: number): Promise<Payment>;
  /** Release an uncompleted payment. Refuses completed ones, so it can never refund by accident. */
  cancel(payId: string): Promise<Payment>;
  /** Return captured money, fully or partly. */
  refund(payId: string, amountTetri: number): Promise<Payment>;
}

/** Carries no request headers, bodies or credentials, so it is safe to log and to return to callers. */
export class TbcError extends Error {
  readonly status: number;
  readonly code: string;
  readonly resultCode: string | undefined;
  constructor(status: number, code: string, message: string, resultCode?: string) {
    super(message);
    this.name = "TbcError";
    this.status = status;
    this.code = code;
    this.resultCode = resultCode;
  }
}
