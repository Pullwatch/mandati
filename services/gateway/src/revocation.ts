// Making a revocation true on the rails. The mandate is revoked in the Gateway at once; this module then
// releases every held-but-uncaptured bank hold and revokes the Solana vault, and keeps trying until both
// rails confirm. The bank is the truth about money: a pass reads what the bank holds, releases it and reads
// again. Progress is stored in SQLite, so a restart resumes where it was.
import type { AuditDraft, Order, Rail } from "@mandati/shared";
import { createKeyedLock } from "./lock.ts";
import type { Store } from "./store.ts";

export type BankHold = {
  holdId: string;
  orderId: string;
  mandateId: string;
  amountTetri: number;
  capturedTetri: number;
  status: "held" | "captured" | "released" | "refunded";
};

/** What revocation needs from the rails. Calls throw when the rail cannot answer; the pass is then retried. */
export interface RevocationRails {
  /** Every hold the bank has for this mandate, including ones the Gateway never heard back about. */
  listHolds(mandateId: string): Promise<BankHold[]>;
  /** Free an uncaptured hold. Releasing a released hold is not an error. */
  releaseHold(holdId: string): Promise<void>;
  /** "revoked": the vault is revoked on chain (now or earlier). "no_vault": the chain has none. */
  revokeVault(mandateId: string): Promise<{ state: "revoked"; signature: string | null } | { state: "no_vault"; permanent?: boolean }>;
}

export type TbcProgress = {
  confirmed: boolean;
  checkedAt: string | null;
  holds: { holdId: string; orderId: string; amountTetri: number; capturedTetri: number; state: BankHold["status"] }[];
  lastError: string | null;
};
export type SolanaProgress = { confirmed: boolean; state: "pending" | "revoked" | "no_vault"; signature: string | null; lastError: string | null };

export type RevocationRecord = {
  mandateId: string;
  requestedAt: string;
  attempts: number;
  nextAttemptAt: string | null;
  confirmedAt: string | null;
  /** null: the mandate does not use this rail. */
  tbc: TbcProgress | null;
  solana: SolanaProgress | null;
};

export const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 60_000];
/** A vault creation sent just before the revoke can still land until its blockhash expires (about 90 s). */
export const NO_VAULT_GRACE_MS = 3 * 60_000;

export type RevokerDeps = {
  store: Store;
  rails: RevocationRails;
  now: () => Date;
  withLock: <T>(key: string, fn: () => Promise<T>) => Promise<T>;
  /** Both must be called while holding the mandate's lock. */
  audit: (draft: Omit<AuditDraft, "at">) => Promise<void>;
  saveOrder: (order: Order, patch: Partial<Order>) => Order;
  retryDelaysMs?: number[];
  noVaultGraceMs?: number;
  /** Runs `fn` after `ms`; returns a cancel function. */
  schedule?: (fn: () => void, ms: number) => () => void;
  log?: (line: string) => void;
};

const text = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

const timer = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms);
  t.unref();
  return () => clearTimeout(t);
};

export function createRevoker(deps: RevokerDeps) {
  const { store, rails, now, withLock } = deps;
  const delays = deps.retryDelaysMs ?? RETRY_DELAYS_MS;
  const grace = deps.noVaultGraceMs ?? NO_VAULT_GRACE_MS;
  const schedule = deps.schedule ?? timer;
  const log = deps.log ?? ((l: string) => console.warn(`[gateway] ${l}`));
  /** One pass per mandate at a time. Separate from the mandate lock, which is never held across a rail call here. */
  const serial = createKeyedLock();
  const timers = new Map<string, () => void>();
  const lastLogged = new Map<string, string>();
  let stopped = false;

  function fresh(mandateId: string, used: readonly Rail[]): RevocationRecord {
    return {
      mandateId,
      requestedAt: now().toISOString(),
      attempts: 0,
      nextAttemptAt: null,
      confirmedAt: null,
      tbc: used.includes("tbc") ? { confirmed: false, checkedAt: null, holds: [], lastError: null } : null,
      solana: used.includes("solana") ? { confirmed: false, state: "pending", signature: null, lastError: null } : null,
    };
  }

  /** Brings Gateway orders in line with the bank's list. Must hold the mandate's lock: nothing is in flight then. */
  async function applyBank(mandateId: string, holds: BankHold[], releasedNow: Set<string>): Promise<void> {
    const orders = store.listOrders(mandateId).filter((o) => o.rail === "tbc");
    const handled = new Set<string>();
    for (const order of orders) {
      if (order.status !== "held" && order.status !== "authorized") continue;
      const hold = holds.find((h) => h.holdId === order.railRef) ?? holds.find((h) => h.orderId === order.id);
      if (!hold) {
        deps.saveOrder(order, { status: "failed" });
        await deps.audit({ type: "rail.failed", mandateId, refId: order.id, payload: { rail: "tbc", detail: "revocation: the bank has no hold for this order" } });
        continue;
      }
      handled.add(hold.holdId);
      if (hold.status === "held") continue; // not released yet: the next pass tries again
      deps.saveOrder(order, { status: hold.status, railRef: hold.holdId });
      await deps.audit({
        type: `rail.${hold.status}`,
        mandateId,
        refId: order.id,
        payload: { rail: "tbc", railRef: hold.holdId, amountTetri: hold.status === "released" ? hold.amountTetri : hold.capturedTetri, source: "revocation" },
      });
    }
    // Holds without a waiting order (the bank answered too late, or the hold was made around the Gateway).
    for (const hold of holds) {
      if (!releasedNow.has(hold.holdId) || handled.has(hold.holdId) || hold.status !== "released") continue;
      const order = orders.find((o) => o.id === hold.orderId);
      if (order?.status === "released") continue; // the bank's callback got here first and is already logged
      await deps.audit({
        type: "rail.released",
        mandateId,
        refId: order?.id ?? hold.holdId,
        payload: { rail: "tbc", railRef: hold.holdId, amountTetri: hold.amountTetri, source: "revocation", unmatched: true },
      });
    }
  }

  async function passTbc(mandateId: string, progress: TbcProgress): Promise<TbcProgress> {
    try {
      const list = async () => (await rails.listHolds(mandateId)).filter((h) => h.mandateId === mandateId);
      let holds = await list();
      let lastError: string | null = null;
      const releasedNow = new Set<string>();
      const open = holds.filter((h) => h.status === "held");
      for (const h of open) {
        try {
          await rails.releaseHold(h.holdId);
          releasedNow.add(h.holdId);
        } catch (e) {
          lastError = `release ${h.holdId}: ${text(e)}`; // it may have been captured meanwhile: the re-read tells
        }
      }
      if (open.length) holds = await list();
      await withLock(mandateId, () => applyBank(mandateId, holds, releasedNow));
      const confirmed = holds.every((h) => h.status !== "held");
      return {
        confirmed,
        checkedAt: now().toISOString(),
        holds: holds.map((h) => ({ holdId: h.holdId, orderId: h.orderId, amountTetri: h.amountTetri, capturedTetri: h.capturedTetri, state: h.status })),
        lastError: confirmed ? null : (lastError ?? "the bank still shows an open hold"),
      };
    } catch (e) {
      return { ...progress, confirmed: false, lastError: text(e) };
    }
  }

  async function passSolana(mandateId: string, progress: SolanaProgress): Promise<SolanaProgress> {
    if (progress.confirmed) return progress; // a revoked vault stays revoked
    try {
      const res = await rails.revokeVault(mandateId);
      if (res.state === "revoked") {
        await withLock(mandateId, () => deps.audit({ type: "rail.released", mandateId, refId: mandateId, payload: { rail: "solana", vaultRevoked: true, signature: res.signature } }));
        return { confirmed: true, state: "revoked", signature: res.signature, lastError: null };
      }
      const registeredAt = Date.parse(store.listAudit(mandateId)[0]?.at ?? now().toISOString());
      const settled = res.permanent === true || now().getTime() - registeredAt >= grace;
      return { confirmed: settled, state: "no_vault", signature: null, lastError: settled ? null : "no vault on chain yet; checking again in case its creation is still in flight" };
    } catch (e) {
      return { ...progress, confirmed: false, state: "pending", lastError: text(e) };
    }
  }

  async function pass(mandateId: string): Promise<RevocationRecord | undefined> {
    const row = store.getMandate(mandateId);
    if (stopped || !row || row.status !== "revoked") return undefined;
    const record = store.getRevocation(mandateId) ?? fresh(mandateId, row.signed.mandate.rails);
    timers.get(mandateId)?.();
    timers.delete(mandateId);
    record.attempts++;
    store.saveRevocation({ ...record, nextAttemptAt: null }); // survives a crash during the rail calls
    const [tbc, solana] = await Promise.all([
      record.tbc ? passTbc(mandateId, record.tbc) : null,
      record.solana ? passSolana(mandateId, record.solana) : null,
    ]);
    if (stopped) return undefined;
    const done = (tbc?.confirmed ?? true) && (solana?.confirmed ?? true);
    const wait = done ? undefined : delays[Math.min(record.attempts, delays.length) - 1];
    const next: RevocationRecord = {
      ...record,
      tbc,
      solana,
      confirmedAt: done ? (record.confirmedAt ?? now().toISOString()) : null,
      nextAttemptAt: wait === undefined ? null : new Date(now().getTime() + wait).toISOString(),
    };
    store.saveRevocation(next);

    const problem = [tbc && !tbc.confirmed ? `bank: ${tbc.lastError}` : "", solana && !solana.confirmed ? `solana: ${solana.lastError}` : ""].filter(Boolean).join("; ");
    if (problem && lastLogged.get(mandateId) !== problem) log(`revocation of ${mandateId} not confirmed yet, retrying: ${problem}`);
    if (!problem && lastLogged.has(mandateId)) log(`revocation of ${mandateId} confirmed`);
    if (problem) lastLogged.set(mandateId, problem);
    else lastLogged.delete(mandateId);

    if (wait !== undefined) timers.set(mandateId, schedule(() => void run(mandateId), wait));
    return next;
  }

  /** One pass now (queued behind a running one). Never throws: failures are recorded and retried. */
  function run(mandateId: string): Promise<RevocationRecord | undefined> {
    return serial(mandateId, () => pass(mandateId)).catch((e) => {
      log(`revocation pass for ${mandateId} failed: ${text(e)}`);
      if (!stopped) timers.set(mandateId, schedule(() => void run(mandateId), delays.at(-1)!));
      return undefined;
    });
  }

  return {
    run,
    /** Resolves when the passes queued so far for this mandate are done. */
    idle: (mandateId: string) => serial(mandateId, async () => {}),
    /** At startup: resume every revocation that the rails have not confirmed, including older ones with no record. */
    async reconcileAll(): Promise<void> {
      await Promise.all(store.listRevokedMandateIds().filter((id) => !store.getRevocation(id)?.confirmedAt).map(run));
    },
    stop(): void {
      stopped = true;
      for (const cancel of timers.values()) cancel();
      timers.clear();
    },
  };
}

export type Revoker = ReturnType<typeof createRevoker>;
