// Typed client for the Gateway, agent and rails, through this app's /api proxy. Every response is parsed.
import type { z } from "zod";
import { ApiError, Approval, Order, SignedMandate } from "@mandati/shared";
import type { SignedMandate as SignedMandateT } from "@mandati/shared";
import { AuditLog, AuditResult, Health, Hold, MandateView, Orders, Registered, Revoked, RunCreated, RunStatus, Vault } from "./contracts.ts";
import type { ServiceName } from "./proxy.ts";

/** down: nothing answered. api: the service refused. shape: it answered with something we do not accept. */
export type FailureKind = "down" | "api" | "shape";

export class ServiceError extends Error {
  readonly kind: FailureKind;
  readonly service: ServiceName;
  readonly code: string;
  readonly status: number;
  constructor(kind: FailureKind, service: ServiceName, code: string, message: string, status: number) {
    super(message);
    this.name = "ServiceError";
    this.kind = kind;
    this.service = service;
    this.code = code;
    this.status = status;
  }
}

export type ClientOptions = { fetch?: typeof fetch; base?: string };

export function createClient(options: ClientOptions = {}) {
  const base = options.base ?? "/api";

  async function call<T>(service: ServiceName, path: string, schema: z.ZodType<T>, body?: unknown): Promise<T> {
    const doFetch = options.fetch ?? globalThis.fetch;
    let res: Response;
    try {
      res = await doFetch(`${base}/${service}/${path}`, {
        ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        cache: "no-store",
      });
    } catch {
      throw new ServiceError("down", service, "SERVICE_DOWN", `${service} is not reachable`, 0);
    }
    const json: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const err = ApiError.safeParse(json);
      const code = err.success ? err.data.error.code : "HTTP_ERROR";
      const message = err.success ? err.data.error.message : `${service} answered ${res.status}`;
      throw new ServiceError(code === "SERVICE_DOWN" ? "down" : "api", service, code, message, res.status);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new ServiceError("shape", service, "BAD_RESPONSE", `${service} sent an unexpected response`, res.status);
    return parsed.data;
  }

  const id = encodeURIComponent;

  return {
    health: (service: ServiceName) => call(service, "health", Health),
    registerMandate: (signed: SignedMandateT) => call("gateway", "mandates", Registered, SignedMandate.parse(signed)),
    getMandate: (mandateId: string) => call("gateway", `mandates/${id(mandateId)}`, MandateView),
    revokeMandate: (mandateId: string) => call("gateway", `mandates/${id(mandateId)}/revoke`, Revoked, {}),
    listOrders: (mandateId: string) => call("gateway", `orders?mandateId=${id(mandateId)}`, Orders),
    getOrder: (orderId: string) => call("gateway", `orders/${id(orderId)}`, Order),
    getApproval: (approvalId: string) => call("gateway", `approvals/${id(approvalId)}`, Approval),
    listAudit: (mandateId: string) => call("gateway", `audit?mandateId=${id(mandateId)}`, AuditLog),
    verifyAudit: (mandateId: string)=> call("gateway", `audit/verify?mandateId=${id(mandateId)}`, AuditResult),
    startRun: (mandateId: string, request: string) => call("agent", "runs", RunCreated, { mandateId, request }),
    getRun: (runId: string) => call("agent", `runs/${id(runId)}`, RunStatus),
    getHold: (holdId: string) => call("tbc", `holds/${id(holdId)}`, Hold),
    getVault: (mandateId: string) => call("solana", `vaults/${id(mandateId)}`, Vault),
  };
}

export type Client = ReturnType<typeof createClient>;
