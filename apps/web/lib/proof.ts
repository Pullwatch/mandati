// The chain of evidence for one mandate, read from the Gateway, the solana-adapter and the audit log.
// Nothing here invents a value: what cannot be read is reported as unavailable, with the reason.
import { mandateHash, verifyAuditChain, verifySignedMandate } from "@mandati/shared";
import type { AuditEntry, Order, SignedMandate } from "@mandati/shared";
import { ServiceError } from "./api.ts";
import type { Client } from "./api.ts";
import { Base58 } from "./contracts.ts";
import type { AuditResult, MandateView, Vault, VaultReceipt } from "./contracts.ts";

/** chain: anyone can check it on Solana. local: only the Gateway, its database or this browser says so. */
export type Source = "chain" | "local";

export type VaultGap = "mock_mandate" | "no_solana_rail" | "adapter_down" | "unconfigured" | "no_vault" | "error";

export type VaultEvidence =
  | { state: "read"; vault: Vault; cluster: string }
  | { state: "unavailable"; why: VaultGap; detail: string };

export type Decided = { at: string; decision: string; reasons: string[]; afterApproval: boolean };

export type ChainCheck =
  /** The receipt account for this order is on chain with the same amount and shop. */
  | { state: "matches"; receipt: VaultReceipt }
  | { state: "differs"; receipt: VaultReceipt }
  /** The vault was read, and its listed receipts do not include this order. */
  | { state: "absent"; complete: boolean }
  | { state: "unread" };

export type OrderEvidence = {
  order: Order;
  decisions: Decided[];
  approval: { status: string; decidedBy: string } | null;
  /** What the rail answered when it refused. */
  railFailure: string | null;
  /** Anchor error name inside that answer, if the vault program refused. */
  programError: string | null;
  holdStatus: string | null;
  chain: ChainCheck | null;
  /** Solana rail only, and only for a well-formed signature on devnet. */
  txUrl: string | null;
};

export type Match = "match" | "mismatch" | "unknown";

export type Evidence = {
  mock: boolean;
  signed: SignedMandate;
  /** Checked here, in this browser. null: this browser cannot verify Ed25519. */
  signatureOk: boolean | null;
  hash: string;
  /** Hash in the Gateway's mandate.registered audit entry. */
  registeredHash: string | null;
  view: MandateView | null;
  orders: OrderEvidence[] | null;
  auditEntries: AuditEntry[] | null;
  vault: VaultEvidence;
  readAt: string;
};

export const explorerUrl = (kind: "tx" | "address", id: string): string | null =>
  Base58.safeParse(id).success ? `https://explorer.solana.com/${kind}/${id}?cluster=devnet` : null;

export function matches(a: string | null | undefined, b: string | null | undefined): Match {
  if (a == null || b == null) return "unknown";
  return a === b ? "match" : "mismatch";
}

/** Fields the vault must share with the signed mandate. The chain keeps whole seconds. */
export function vaultChecks(signed: SignedMandate, hash: string, vault: Vault): { field: "hash" | "budget" | "stepUp" | "expiry"; result: Match }[] {
  const m = signed.mandate;
  const same = (ok: boolean): Match => (ok ? "match" : "mismatch");
  return [
    { field: "hash", result: same(vault.mandateHash === hash) },
    { field: "budget", result: same(vault.budgetTetri === m.budgetTetri) },
    { field: "stepUp", result: same(vault.stepUpAboveTetri === m.stepUpAboveTetri) },
    { field: "expiry", result: same(Math.floor(Date.parse(vault.expiresAt) / 1000) === Math.floor(Date.parse(m.expiresAt) / 1000)) },
  ];
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

export function programErrorIn(detail: string): string | null {
  return /"programError"\s*:\s*"([A-Za-z0-9_]{1,60})"/.exec(detail)?.[1] ?? null;
}

/** Rail answers can quote key file paths; those stay off the screen. */
export const withoutPaths = (detail: string): string => detail.replace(/ ?\((?:[A-Za-z]:\\|\/)[^)]*\)/g, "");

export function orderEvidence(order: Order, log: AuditEntry[] | null, vault: VaultEvidence, holdStatus: string | null): OrderEvidence {
  const entries = log ?? [];
  const mine = entries.filter((e) => e.refId === order.id);
  const decisions = mine
    .filter((e) => e.type === "payment.decided")
    .map((e) => ({
      at: e.at,
      decision: text(e.payload.decision),
      reasons: Array.isArray(e.payload.reasons) ? e.payload.reasons.map(String) : [],
      afterApproval: e.payload.afterApproval === true,
    }));
  const approved = entries.filter((e) => e.type === "approval.decided" && e.payload.orderId === order.id).at(-1);
  const failure = mine.filter((e) => e.type === "rail.failed").at(-1);
  const railFailure = failure ? withoutPaths(text(failure.payload.detail)) : null;

  let chain: ChainCheck | null = null;
  let txUrl: string | null = null;
  if (order.rail === "solana") {
    if (vault.state !== "read" || vault.vault.receipts === null) chain = { state: "unread" };
    else {
      const receipt = vault.vault.receipts.find((r) => r.orderId === order.id);
      if (receipt) {
        const same = receipt.amountTetri === order.amountTetri && receipt.merchant === order.merchantId;
        chain = { state: same ? "matches" : "differs", receipt };
      } else {
        chain = { state: "absent", complete: vault.vault.receiptCount === vault.vault.receipts.length };
      }
    }
    // A signature on this rail was sent to devnet by the adapter; without a vault read we still know the rail.
    if (order.railRef && (vault.state !== "read" || vault.cluster === "devnet")) txUrl = explorerUrl("tx", order.railRef);
  }

  return {
    order,
    decisions,
    approval: approved ? { status: text(approved.payload.status), decidedBy: text(approved.payload.decidedBy) } : null,
    railFailure,
    programError: railFailure ? programErrorIn(railFailure) : null,
    holdStatus,
    chain,
    txUrl,
  };
}

const gap = (why: VaultGap, detail = ""): VaultEvidence => ({ state: "unavailable", why, detail });

/** "AGENT_KEYPAIR_PATH (C:\Users\...)" -> "AGENT_KEYPAIR_PATH": local file paths stay off the screen. */
const settingName = (line: string) => line.replace(/\s*\(.*$/, "").split(/[\\/]/).at(-1)!;

export async function readVault(client: Client, signed: SignedMandate): Promise<VaultEvidence> {
  if (!signed.mandate.rails.includes("solana")) return gap("no_solana_rail");
  let cluster: string;
  try {
    const health = await client.health("solana");
    if (health.mode === "unconfigured") return gap("unconfigured", (health.missing ?? []).map(settingName).join(", "));
    cluster = health.mode;
  } catch (e) {
    return unreadable(e);
  }
  try {
    const vault = await client.getVault(signed.mandate.id);
    if (vault.mandateId !== signed.mandate.id) return gap("error", "the adapter answered for another mandate");
    return { state: "read", vault, cluster };
  } catch (e) {
    return unreadable(e);
  }
}

function unreadable(e: unknown): VaultEvidence {
  if (!(e instanceof ServiceError)) return gap("error", e instanceof Error ? e.message : String(e));
  if (e.kind === "down") return gap("adapter_down", e.code);
  if (e.code === "VAULT_NOT_FOUND") return gap("no_vault", e.code);
  if (e.code === "SOLANA_NOT_CONFIGURED") return gap("unconfigured", e.code);
  return gap("error", `${e.code}: ${e.message}`);
}

async function checkSignature(signed: SignedMandate): Promise<boolean | null> {
  try {
    await globalThis.crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
  } catch {
    return null;
  }
  return verifySignedMandate(signed);
}

const optional = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

/** Throws if the Gateway cannot give the mandate itself: without it there is nothing to prove. */
export async function loadEvidence(client: Client, mandateId: string): Promise<Evidence> {
  const view = await client.getMandate(mandateId);
  const [orders, log, vault] = await Promise.all([
    optional(client.listOrders(mandateId)),
    optional(client.listAudit(mandateId)),
    readVault(client, view.signed),
  ]);
  const proofs = orders
    ? await Promise.all(
        [...orders]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map(async (o) => {
            const hold = o.rail === "tbc" && o.railRef ? await optional(client.getHold(o.railRef)) : null;
            return orderEvidence(o, log, vault, hold?.status ?? null);
          }),
      )
    : null;
  const registered = log?.find((e) => e.type === "mandate.registered")?.payload.mandateHash;
  return {
    mock: false,
    signed: view.signed,
    signatureOk: await checkSignature(view.signed),
    hash: await mandateHash(view.signed.mandate),
    registeredHash: typeof registered === "string" ? registered : null,
    view,
    orders: proofs,
    auditEntries: log,
    vault,
    readAt: new Date().toISOString(),
  };
}

/** A mandate that exists only in this browser: its signature and hash are real, nothing else exists. */
export async function mockEvidence(signed: SignedMandate): Promise<Evidence> {
  return {
    mock: true,
    signed,
    signatureOk: await checkSignature(signed),
    hash: await mandateHash(signed.mandate),
    registeredHash: null,
    view: null,
    orders: null,
    auditEntries: null,
    vault: gap("mock_mandate"),
    readAt: new Date().toISOString(),
  };
}

export type AuditProof = {
  gateway: AuditResult;
  /** The same log checked again in this browser. */
  here: { ok: boolean; entries: number; headHash: string | null; startsWithMandate: boolean };
};

export async function verifyAudit(client: Client, mandateId: string, hash: string): Promise<AuditProof> {
  const [gateway, log] = await Promise.all([client.verifyAudit(mandateId), client.listAudit(mandateId)]);
  const check = await verifyAuditChain(log);
  return {
    gateway,
    here: {
      ok: check.ok,
      entries: log.length,
      headHash: log.at(-1)?.hash ?? null,
      startsWithMandate: log[0]?.type === "mandate.registered" && log[0].payload.mandateHash === hash,
    },
  };
}
