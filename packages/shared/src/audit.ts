// Hash-chained audit log. Each entry's hash covers its content and the previous hash.
import { AuditEntry } from "./schemas.ts";
import type { AuditEntry as AuditEntryT, AuditEventType } from "./schemas.ts";
import { canonicalJson, sha256Hex } from "./encoding.ts";

export const GENESIS_HASH = "0".repeat(64);
const AUDIT_DOMAIN = "mandati:audit:v1\n";

export type AuditDraft = {
  at: string;
  type: AuditEventType;
  mandateId: string;
  refId: string | null;
  payload: Record<string, unknown>;
};

export function computeAuditHash(entry: Omit<AuditEntryT, "hash">): Promise<string> {
  const { seq, at, type, mandateId, refId, payload, prevHash } = entry;
  return sha256Hex(AUDIT_DOMAIN + canonicalJson({ seq, at, type, mandateId, refId, payload, prevHash }));
}

/** Builds the next entry after `prev` (null for the first entry). */
export async function appendAudit(prev: AuditEntryT | null, draft: AuditDraft): Promise<AuditEntryT> {
  const body = {
    seq: prev ? prev.seq + 1 : 0,
    prevHash: prev ? prev.hash : GENESIS_HASH,
    ...draft,
  };
  return AuditEntry.parse({ ...body, hash: await computeAuditHash(body) });
}

export type ChainCheck = { ok: true } | { ok: false; seq: number; reason: string };

export async function verifyAuditChain(entries: readonly unknown[]): Promise<ChainCheck> {
  let prevHash = GENESIS_HASH;
  for (let i = 0; i < entries.length; i++) {
    const parsed = AuditEntry.safeParse(entries[i]);
    if (!parsed.success) return { ok: false, seq: i, reason: "schema" };
    const e = parsed.data;
    if (e.seq !== i) return { ok: false, seq: i, reason: "seq gap" };
    if (e.prevHash !== prevHash) return { ok: false, seq: i, reason: "prevHash mismatch" };
    if ((await computeAuditHash(e)) !== e.hash) return { ok: false, seq: i, reason: "hash mismatch" };
    prevHash = e.hash;
  }
  return { ok: true };
}
