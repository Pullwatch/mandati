// What the adapter must remember itself, because real TBC cannot list payments.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Entry = { orderId: string; payId: string; mandateId: string; merchantId: string; amountTetri: number };

type Row = { order_id: string; pay_id: string; mandate_id: string; merchant_id: string; amount_tetri: number };
const toEntry = (r: Row): Entry => ({ orderId: r.order_id, payId: r.pay_id, mandateId: r.mandate_id, merchantId: r.merchant_id, amountTetri: Number(r.amount_tetri) });

export function openRegistry(file: string) {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS payments (order_id TEXT PRIMARY KEY, pay_id TEXT NOT NULL UNIQUE, mandate_id TEXT NOT NULL,
      merchant_id TEXT NOT NULL, amount_tetri INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS watched (mandate_id TEXT PRIMARY KEY);
  `);
  const q = {
    insert: db.prepare("INSERT INTO payments (order_id, pay_id, mandate_id, merchant_id, amount_tetri) VALUES (?, ?, ?, ?, ?)"),
    byOrder: db.prepare("SELECT * FROM payments WHERE order_id = ?"),
    byPay: db.prepare("SELECT * FROM payments WHERE pay_id = ?"),
    all: db.prepare("SELECT * FROM payments"),
    watch: db.prepare("INSERT OR IGNORE INTO watched (mandate_id) VALUES (?)"),
    mandates: db.prepare("SELECT mandate_id FROM watched UNION SELECT mandate_id FROM payments"),
  };
  const one = (r: unknown) => (r ? toEntry(r as Row) : null);

  return {
    add(e: Entry) {
      q.insert.run(e.orderId, e.payId, e.mandateId, e.merchantId, e.amountTetri);
    },
    byOrder: (orderId: string) => one(q.byOrder.get(orderId)),
    byPay: (payId: string) => one(q.byPay.get(payId)),
    all: () => (q.all.all() as Row[]).map(toEntry),
    watch(mandateId: string) {
      q.watch.run(mandateId);
    },
    mandates: () => (q.mandates.all() as { mandate_id: string }[]).map((r) => r.mandate_id),
  };
}

export type Registry = ReturnType<typeof openRegistry>;
