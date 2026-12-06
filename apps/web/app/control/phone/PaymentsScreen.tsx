"use client";
// Payments tab: the mandate's orders from the Gateway (GET /orders?mandateId=...).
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
  return (
    <ul className="ph-pay-list" aria-label="Payments">
      {load.data.map((p) => (
        <li key={p.id} className="ph-pay" aria-label={p.label}>
          <span className="ph-pay-main" aria-hidden="true">
            <span className="ph-pay-merchant">{p.merchant}</span>
            <span className="ph-pay-amount">{p.amount}</span>
          </span>
          <span className="ph-pay-meta" aria-hidden="true">
            <span className={`ph-state-chip ph-tone-${p.tone}`}>{p.statusLabel}</span>
            <span className={`ph-rail ph-rail-${p.rail}`}>{p.railLabel}</span>
            <span className="ph-pay-when">{when(p.createdAt)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
