// SIMULATED bank (mock, not real TBC). Lock #1: a per-mandate cap that holds even if the Gateway is bypassed.
// Every method is synchronous, so one process cannot interleave two cap checks.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type HoldStatus = "held" | "captured" | "released" | "refunded";

export type Cap = { mandateId: string; capTetri: number; expiresAt: string };
export type HoldInput = { orderId: string; mandateId: string; merchantId: string; amountTetri: number; idempotencyKey: string };
export type Hold = HoldInput & { holdId: string; status: HoldStatus; capturedTetri: number; refundedTetri: number };

/** A state change to report to the Gateway. */
export type BankEvent = { orderId: string; holdId: string; event: "held" | "captured" | "released" | "refunded"; amountTetri: number; detail?: string };

export type ErrStatus = 400 | 402 | 404 | 409;
export type Result<T> = { ok: true; body: T; event?: BankEvent } | { ok: false; status: ErrStatus; code: string; message: string };

const err = (status: ErrStatus, code: string, message: string) => ({ ok: false as const, status, code, message });

function randomId(prefix: "hold" | "rfnd"): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(10));
  return `${prefix}_${Buffer.from(bytes).toString("hex")}`;
}

type HoldRow = {
  hold_id: string; order_id: string; mandate_id: string; merchant_id: string; idem_key: string;
  amount_tetri: number; captured_tetri: number; refunded_tetri: number; status: HoldStatus;
};

const toHold = (r: HoldRow): Hold => ({
  holdId: r.hold_id,
  orderId: r.order_id,
  mandateId: r.mandate_id,
  merchantId: r.merchant_id,
  idempotencyKey: r.idem_key,
  amountTetri: Number(r.amount_tetri),
  capturedTetri: Number(r.captured_tetri),
  refundedTetri: Number(r.refunded_tetri),
  status: r.status,
});

export function openBank(file: string, now: () => Date = () => new Date()) {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS caps (mandate_id TEXT PRIMARY KEY, cap_tetri INTEGER NOT NULL, expires_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS holds (
      hold_id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE, mandate_id TEXT NOT NULL, merchant_id TEXT NOT NULL,
      idem_key TEXT NOT NULL UNIQUE, amount_tetri INTEGER NOT NULL, captured_tetri INTEGER NOT NULL DEFAULT 0,
      refunded_tetri INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL
    );
  `);
  const q = {
    cap: db.prepare("SELECT cap_tetri, expires_at FROM caps WHERE mandate_id = ?"),
    insertCap: db.prepare("INSERT INTO caps (mandate_id, cap_tetri, expires_at) VALUES (?, ?, ?)"),
    // held reserves the full amount; captured keeps what was taken minus refunds; released frees everything.
    used: db.prepare(`SELECT COALESCE(SUM(CASE status WHEN 'held' THEN amount_tetri WHEN 'released' THEN 0
      ELSE captured_tetri - refunded_tetri END), 0) AS total FROM holds WHERE mandate_id = ?`),
    hold: db.prepare("SELECT * FROM holds WHERE hold_id = ?"),
    holdByKey: db.prepare("SELECT * FROM holds WHERE idem_key = ?"),
    holdByOrder: db.prepare("SELECT * FROM holds WHERE order_id = ?"),
    holds: db.prepare("SELECT * FROM holds ORDER BY rowid"),
    insertHold: db.prepare(
      "INSERT INTO holds (hold_id, order_id, mandate_id, merchant_id, idem_key, amount_tetri, status) VALUES (?, ?, ?, ?, ?, ?, 'held')",
    ),
    updateHold: db.prepare("UPDATE holds SET status = ?, captured_tetri = ?, refunded_tetri = ? WHERE hold_id = ?"),
  };

  const capOf = (mandateId: string): Cap | null => {
    const r = q.cap.get(mandateId) as { cap_tetri: number; expires_at: string } | undefined;
    return r ? { mandateId, capTetri: Number(r.cap_tetri), expiresAt: r.expires_at } : null;
  };
  const usedTetri = (mandateId: string) => Number((q.used.get(mandateId) as { total: number }).total);
  const getHold = (holdId: string): Hold | null => {
    const r = q.hold.get(holdId) as HoldRow | undefined;
    return r ? toHold(r) : null;
  };
  const save = (h: Hold) => q.updateHold.run(h.status, h.capturedTetri, h.refundedTetri, h.holdId);
  const unknownHold = (holdId: string) => err(404, "HOLD_NOT_FOUND", `unknown hold ${holdId}`);

  return {
    db,
    getHold,
    usedTetri,
    listHolds: (): Hold[] => (q.holds.all() as HoldRow[]).map(toHold),

    /** A cap is set once. Repeating it is harmless; changing it is refused, so nobody can raise a limit. */
    setCap(cap: Cap): Result<{ mandateId: string; capTetri: number; usedTetri: number }> {
      const prior = capOf(cap.mandateId);
      if (prior) {
        if (prior.capTetri !== cap.capTetri || Date.parse(prior.expiresAt) !== Date.parse(cap.expiresAt))
          return err(409, "CAP_EXISTS", `cap for ${cap.mandateId} is already set and cannot be changed`);
      } else {
        if (now().getTime() >= Date.parse(cap.expiresAt)) return err(400, "CAP_EXPIRED", `expiresAt ${cap.expiresAt} is in the past`);
        q.insertCap.run(cap.mandateId, cap.capTetri, cap.expiresAt);
      }
      return { ok: true, body: { mandateId: cap.mandateId, capTetri: cap.capTetri, usedTetri: usedTetri(cap.mandateId) } };
    },

    hold(input: HoldInput): Result<{ holdId: string; status: "held" }> {
      const byKey = q.holdByKey.get(input.idempotencyKey) as HoldRow | undefined;
      if (byKey) {
        const h = toHold(byKey);
        const same = h.orderId === input.orderId && h.mandateId === input.mandateId && h.merchantId === input.merchantId && h.amountTetri === input.amountTetri;
        // A replay answers like the first call and reports nothing new.
        return same ? { ok: true, body: { holdId: h.holdId, status: "held" } } : err(409, "DUPLICATE_REQUEST", "idempotencyKey was used with a different request");
      }
      if (q.holdByOrder.get(input.orderId)) return err(409, "DUPLICATE_REQUEST", `order ${input.orderId} already has a hold`);
      const cap = capOf(input.mandateId);
      if (!cap) return err(404, "CAP_NOT_FOUND", `no cap for ${input.mandateId}`);
      if (now().getTime() >= Date.parse(cap.expiresAt)) return err(402, "CAP_EXPIRED", `cap expired at ${cap.expiresAt}`);
      const left = cap.capTetri - usedTetri(input.mandateId);
      if (input.amountTetri > left) return err(402, "CAP_EXCEEDED", `amount ${input.amountTetri} tetri exceeds remaining cap ${left} tetri`);
      const holdId = randomId("hold");
      q.insertHold.run(holdId, input.orderId, input.mandateId, input.merchantId, input.idempotencyKey, input.amountTetri);
      return { ok: true, body: { holdId, status: "held" }, event: { orderId: input.orderId, holdId, event: "held", amountTetri: input.amountTetri } };
    },

    /** One capture per hold; the part not captured is freed. */
    capture(holdId: string, amountTetri: number): Result<{ holdId: string; status: "captured" }> {
      const h = getHold(holdId);
      if (!h) return unknownHold(holdId);
      const body = { holdId, status: "captured" as const };
      if (h.status === "captured" && h.capturedTetri === amountTetri) return { ok: true, body };
      if (h.status !== "held") return err(409, "INVALID_STATE", `cannot capture a ${h.status} hold`);
      if (amountTetri > h.amountTetri) return err(409, "CAPTURE_EXCEEDS_HOLD", `capture ${amountTetri} exceeds held ${h.amountTetri}`);
      save({ ...h, status: "captured", capturedTetri: amountTetri });
      return { ok: true, body, event: { orderId: h.orderId, holdId, event: "captured", amountTetri } };
    },

    release(holdId: string): Result<{ holdId: string; status: "released" }> {
      const h = getHold(holdId);
      if (!h) return unknownHold(holdId);
      const body = { holdId, status: "released" as const };
      if (h.status === "released") return { ok: true, body };
      if (h.status !== "held") return err(409, "INVALID_STATE", `cannot release a ${h.status} hold`);
      save({ ...h, status: "released" });
      return { ok: true, body, event: { orderId: h.orderId, holdId, event: "released", amountTetri: h.amountTetri } };
    },

    /** Partial refunds add up; the Gateway is told only when the captured amount is fully returned. */
    refund(holdId: string, amountTetri: number, reason: string): Result<{ refundId: string; status: "refunded" }> {
      const h = getHold(holdId);
      if (!h) return unknownHold(holdId);
      if (h.status !== "captured") return err(409, "INVALID_STATE", `cannot refund a ${h.status} hold`);
      const left = h.capturedTetri - h.refundedTetri;
      if (amountTetri > left) return err(409, "REFUND_EXCEEDS_CAPTURE", `refund ${amountTetri} exceeds refundable ${left}`);
      const refundedTetri = h.refundedTetri + amountTetri;
      const full = refundedTetri === h.capturedTetri;
      save({ ...h, refundedTetri, status: full ? "refunded" : "captured" });
      const body = { refundId: randomId("rfnd"), status: "refunded" as const };
      return full
        ? { ok: true, body, event: { orderId: h.orderId, holdId, event: "refunded", amountTetri: refundedTetri, detail: reason.slice(0, 500) } }
        : { ok: true, body };
    },
  };
}

export type Bank = ReturnType<typeof openBank>;
