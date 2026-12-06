"use client";
// Payments tab: the mandate's orders from the Gateway (GET /orders?mandateId=...). Tap a payment for its
// details; Refund is listed there as Under development (the Gateway has no refund route yet).
import { useState } from "react";
import { BottomSheet } from "./BottomSheet.tsx";
import { GlyphIcon } from "./icons.tsx";
import type { Load, PaymentRow } from "./live.ts";
import { EmptyBlock, ErrorBlock, LoadingBlock } from "./states.tsx";

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function PaymentsScreen({ load, onRetry }: { load: Load<PaymentRow[]> | null; onRetry: () => void }) {
  return (
    <section className="ph-page" aria-labelledby="ph-pay-title">
      <header className="ph-page-head">
        <div>
          <p className="ph-brand">Demo Bank <span className="ph-concept">Concept demo</span></p>
          <h1 id="ph-pay-title" className="ph-title">Payments</h1>
        </div>
        {load ? (
          <button type="button" className="ph-icon-btn" aria-label="Refresh payments" onClick={onRetry} disabled={load.state === "loading"}>
            <GlyphIcon name="refresh" />
          </button>
        ) : null}
      </header>
      <PaymentsBody load={load} onRetry={onRetry} />
    </section>
  );
}

function PaymentsBody({ load, onRetry }: { load: Load<PaymentRow[]> | null; onRetry: () => void }) {
  if (!load) return <EmptyBlock title="No mandate connected" note="Sign a mandate in the wallet app on this device, or open this page with ?mandate=mnd_…" />;
  if (load.state === "loading") return <LoadingBlock label="Loading payments…" />;
  if (load.state === "error") return <ErrorBlock message={load.message} onRetry={onRetry} />;
  if (load.data.length === 0) return <EmptyBlock title="No payments yet" note="Payments the agent makes under this mandate appear here." />;
  return <PaymentsList rows={load.data} />;
}

export function PaymentsList({ rows, initialOpen = null }: { rows: PaymentRow[]; initialOpen?: string | null }) {
  const [openId, setOpenId] = useState<string | null>(initialOpen);
  const open = rows.find((p) => p.id === openId) ?? null;
  return (
    <>
      <ul className="ph-pay-list" aria-label="Payments">
        {rows.map((p) => (
          <li key={p.id} className="ph-pay ph-pay-tap" aria-label={p.label}>
            <button type="button" className="ph-pay-open" aria-label={`${p.label}. Details`} onClick={() => setOpenId(p.id)}>
              <span className="ph-pay-main" aria-hidden="true">
                <span className="ph-pay-merchant">{p.merchant}</span>
                <span className="ph-pay-amount">{p.amount}</span>
              </span>
              <span className="ph-pay-meta" aria-hidden="true">
                <span className={`ph-state-chip ph-tone-${p.tone}`}>{p.statusLabel}</span>
                <span className={`ph-rail ph-rail-${p.rail}`}>{p.railLabel}</span>
                <span className="ph-pay-when">{when(p.createdAt)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <BottomSheet title={open ? `${open.merchant} · ${open.amount}` : "Payment"} open={open !== null} onClose={() => setOpenId(null)}>
        {open ? <PaymentDetail row={open} onClose={() => setOpenId(null)} /> : null}
      </BottomSheet>
    </>
  );
}

function PaymentDetail({ row, onClose }: { row: PaymentRow; onClose: () => void }) {
  const rows: [string, string][] = [
    ["Status", row.statusLabel],
    ["Rail", row.railLabel],
    ["When", when(row.createdAt)],
    ["Order", row.id],
  ];
  return (
    <>
      <dl className="ph-dl ph-pay-detail">
        {rows.map(([k, v]) => (
          <div key={k} className="ph-dl-row">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <ul className="ph-dl ph-ud-list" aria-label="Actions">
        <li className="ph-ud-item">
          <span className="ph-ud-item-top">
            <span className="ph-ud-item-title">Refund</span>
            <span className="ph-ud-badge ph-ud-badge-sm">Under development</span>
          </span>
          <span className="ph-ud-item-note">The Gateway has no refund route yet, so this app cannot start a refund.</span>
        </li>
      </ul>
      <div className="ph-sheet-actions">
        <button type="button" className="ph-btn ph-btn-wide" aria-label="Close" data-autofocus onClick={onClose}>Close</button>
      </div>
    </>
  );
}
