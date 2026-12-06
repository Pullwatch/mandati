// SQLite persistence (node:sqlite, built into Node 22). Rows keep the full JSON plus the columns we query on.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Approval, AuditEntry, Cart, Decision, Order, OrderStatus, SignedMandate } from "@mandati/shared";

import type { RevocationRecord } from "./revocation.ts";

export type MandateStatus = "active" | "revoked";
export type MandateRow = { signed: SignedMandate; mandateHash: string; status: MandateStatus };
export type OrderRow = { order: Order; cart: Cart; decision: Decision; idempotencyKey: string; requestHash: string };

/** Orders in these states hold part of the budget. */
export const RESERVING_STATUSES: readonly OrderStatus[] = ["pending_approval", "authorized", "held", "captured"];

/** Orders in these states were allowed to move money. */
export const ALLOWED_STATUSES: readonly OrderStatus[] = ["authorized", "held", "captured"];

export function openStore(file: string) {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS mandates (
      id TEXT PRIMARY KEY, signed_json TEXT NOT NULL, mandate_hash TEXT NOT NULL, status TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, mandate_id TEXT NOT NULL, status TEXT NOT NULL, amount_tetri INTEGER NOT NULL,
      order_json TEXT NOT NULL, cart_json TEXT NOT NULL, decision_json TEXT NOT NULL,
      idem_key TEXT NOT NULL, request_hash TEXT NOT NULL, UNIQUE (mandate_id, idem_key)
    );
    CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY, order_id TEXT NOT NULL, mandate_id TEXT NOT NULL, approval_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS revocations (mandate_id TEXT PRIMARY KEY, record_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS audit (
      mandate_id TEXT NOT NULL, seq INTEGER NOT NULL, entry_json TEXT NOT NULL, PRIMARY KEY (mandate_id, seq)
    );
  `);

  const q = {
    insertMandate: db.prepare("INSERT INTO mandates (id, signed_json, mandate_hash, status) VALUES (?, ?, ?, ?)"),
    getMandate: db.prepare("SELECT signed_json, mandate_hash, status FROM mandates WHERE id = ?"),
    setMandateStatus: db.prepare("UPDATE mandates SET status = ? WHERE id = ?"),
    insertOrder: db.prepare(
      "INSERT INTO orders (id, mandate_id, status, amount_tetri, order_json, cart_json, decision_json, idem_key, request_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ),
    updateOrder: db.prepare("UPDATE orders SET status = ?, order_json = ? WHERE id = ?"),
    getOrder: db.prepare("SELECT * FROM orders WHERE id = ?"),
    getOrderByIdem: db.prepare("SELECT * FROM orders WHERE mandate_id = ? AND idem_key = ?"),
    listOrders: db.prepare("SELECT * FROM orders WHERE mandate_id = ? ORDER BY rowid"),
    reserved: db.prepare(
      `SELECT COALESCE(SUM(amount_tetri), 0) AS total FROM orders
       WHERE mandate_id = ? AND id != ? AND status IN (${RESERVING_STATUSES.map(() => "?").join(",")})`,
    ),
    spent: db.prepare("SELECT COALESCE(SUM(amount_tetri), 0) AS total FROM orders WHERE mandate_id = ? AND status = ?"),
    revoked: db.prepare("SELECT id FROM mandates WHERE status = 'revoked'"),
    saveRevocation: db.prepare("INSERT INTO revocations (mandate_id, record_json) VALUES (?, ?) ON CONFLICT (mandate_id) DO UPDATE SET record_json = excluded.record_json"),
    getRevocation: db.prepare("SELECT record_json FROM revocations WHERE mandate_id = ?"),
    insertApproval: db.prepare("INSERT INTO approvals (id, order_id, mandate_id, approval_json) VALUES (?, ?, ?, ?)"),
    updateApproval: db.prepare("UPDATE approvals SET approval_json = ? WHERE id = ?"),
    getApproval: db.prepare("SELECT approval_json FROM approvals WHERE id = ?"),
    lastAudit: db.prepare("SELECT entry_json FROM audit WHERE mandate_id = ? ORDER BY seq DESC LIMIT 1"),
    insertAudit: db.prepare("INSERT INTO audit (mandate_id, seq, entry_json) VALUES (?, ?, ?)"),
    listAudit: db.prepare("SELECT entry_json FROM audit WHERE mandate_id = ? ORDER BY seq"),
  };

  const toOrderRow = (r: Record<string, unknown>): OrderRow => ({
    order: JSON.parse(r.order_json as string),
    cart: JSON.parse(r.cart_json as string),
    decision: JSON.parse(r.decision_json as string),
    idempotencyKey: r.idem_key as string,
    requestHash: r.request_hash as string,
  });

  return {
    close: () => db.close(),

    insertMandate(signed: SignedMandate, mandateHash: string): void {
      q.insertMandate.run(signed.mandate.id, JSON.stringify(signed), mandateHash, "active");
    },
    getMandate(id: string): MandateRow | undefined {
      const r = q.getMandate.get(id) as Record<string, string> | undefined;
      return r && { signed: JSON.parse(r.signed_json!), mandateHash: r.mandate_hash!, status: r.status as MandateStatus };
    },
    setMandateStatus(id: string, status: MandateStatus): void {
      q.setMandateStatus.run(status, id);
    },

    listRevokedMandateIds(): string[] {
      return (q.revoked.all() as { id: string }[]).map((r) => r.id);
    },
    saveRevocation(record: RevocationRecord): void {
      q.saveRevocation.run(record.mandateId, JSON.stringify(record));
    },
    getRevocation(mandateId: string): RevocationRecord | undefined {
      const r = q.getRevocation.get(mandateId) as { record_json: string } | undefined;
      return r && JSON.parse(r.record_json);
    },

    insertOrder(row: OrderRow): void {
      const o = row.order;
      q.insertOrder.run(o.id, o.mandateId, o.status, o.amountTetri, JSON.stringify(o), JSON.stringify(row.cart),
        JSON.stringify(row.decision), row.idempotencyKey, row.requestHash);
    },
    updateOrder(order: Order): void {
      q.updateOrder.run(order.status, JSON.stringify(order), order.id);
    },
    getOrder(id: string): OrderRow | undefined {
      const r = q.getOrder.get(id) as Record<string, unknown> | undefined;
      return r && toOrderRow(r);
    },
    getOrderByIdempotencyKey(mandateId: string, key: string): OrderRow | undefined {
      const r = q.getOrderByIdem.get(mandateId, key) as Record<string, unknown> | undefined;
      return r && toOrderRow(r);
    },
    listOrders(mandateId: string): Order[] {
      return (q.listOrders.all(mandateId) as Record<string, unknown>[]).map((r) => toOrderRow(r).order);
    },
    /** Budget held by other orders of the mandate (excluding `exceptOrderId`). */
    reservedTetri(mandateId: string, exceptOrderId = ""): number {
      return Number((q.reserved.get(mandateId, exceptOrderId, ...RESERVING_STATUSES) as { total: number }).total);
    },
    /** Money allowed to move (with or without approval) by orders created after `sinceMs`. Pending, blocked, failed, released and refunded orders do not count. */
    allowedTetriSince(mandateId: string, sinceMs: number): number {
      return this.listOrders(mandateId)
        .filter((o) => ALLOWED_STATUSES.includes(o.status) && Date.parse(o.createdAt) > sinceMs)
        .reduce((sum, o) => sum + o.amountTetri, 0);
    },
    tetriInStatus(mandateId: string, status: OrderStatus): number {
      return Number((q.spent.get(mandateId, status) as { total: number }).total);
    },

    insertApproval(a: Approval): void {
      q.insertApproval.run(a.id, a.orderId, a.mandateId, JSON.stringify(a));
    },
    updateApproval(a: Approval): void {
      q.updateApproval.run(JSON.stringify(a), a.id);
    },
    getApproval(id: string): Approval | undefined {
      const r = q.getApproval.get(id) as { approval_json: string } | undefined;
      return r && JSON.parse(r.approval_json);
    },

    lastAudit(mandateId: string): AuditEntry | null {
      const r = q.lastAudit.get(mandateId) as { entry_json: string } | undefined;
      return r ? JSON.parse(r.entry_json) : null;
    },
    insertAudit(e: AuditEntry): void {
      q.insertAudit.run(e.mandateId, e.seq, JSON.stringify(e));
    },
    listAudit(mandateId: string): AuditEntry[] {
      return (q.listAudit.all(mandateId) as { entry_json: string }[]).map((r) => JSON.parse(r.entry_json));
    },
  };
}

export type Store = ReturnType<typeof openStore>;
