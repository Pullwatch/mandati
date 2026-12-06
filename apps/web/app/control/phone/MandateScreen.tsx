"use client";
// Mandate detail (opened from the wallet card): GET /mandates/:id.
import { formatGel } from "@mandati/shared";
import { HOSTED_DEMO } from "../../../lib/hostedRoutes.ts";
import type { Load, WalletModel } from "./live.ts";
import { RAIL_CHIP } from "./live.ts";
import { EmptyBlock, ErrorBlock, LoadingBlock } from "./states.tsx";

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function MandateScreen({ load, onBack, onRetry }: { load: Load<WalletModel> | null; onBack: () => void; onRetry: () => void }) {
  return (
    <section className="ph-page" aria-labelledby="ph-mnd-title">
      <header className="ph-bar">
        <button type="button" className="ph-back" onClick={onBack} aria-label="Back">
          <svg width="12" height="20" viewBox="0 0 12 20" aria-hidden="true">
            <path d="M10 2 2 10l8 8" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>Back</span>
        </button>
      </header>
      <h1 id="ph-mnd-title" className="ph-title ph-title-pad">Mandate</h1>
      {!load ? (
        <EmptyBlock title="No mandate connected" note="Sign a mandate in the wallet app on this device, or open this page with ?mandate=mnd_…" />
      ) : load.state === "loading" ? (
        <LoadingBlock label="Loading mandate…" />
      ) : load.state === "error" ? (
        <ErrorBlock message={load.message} onRetry={onRetry} />
      ) : (
        <MandateDetails w={load.data} />
      )}
    </section>
  );
}

function MandateDetails({ w }: { w: WalletModel }) {
  const rows: [string, string][] = [
    ["Owner", w.owner],
    ["Status", w.statusLabel],
    ["Remaining", formatGel(w.remainingTetri)],
    ["Spent", formatGel(w.spentTetri)],
    ["On hold", formatGel(w.heldTetri)],
    ["Budget", formatGel(w.budgetTetri)],
    ["Approval above", formatGel(w.stepUpTetri)],
    ["Categories", w.categories.join(", ")],
    ["Shops", w.merchants ? w.merchants.join(", ") : "Any shop in these categories"],
    ["Rails", w.rails.map((r) => RAIL_CHIP[r]).join(", ")],
    ...(w.deliveryCity ? ([["Delivery", w.deliveryCity]] as [string, string][]) : []),
    ["Expires", when(w.expiresAt)],
    ["Mandate id", w.mandateId],
  ];
  return (
    <>
      <p className="ph-live-note">{HOSTED_DEMO ? <><span className="ph-src ph-src-demo">Demo data</span> recorded, not from a Gateway</> : <><span className="ph-src ph-src-live">Live</span> from the Gateway</>}</p>
      <dl className="ph-dl">
        {rows.map(([k, v]) => (
          <div key={k} className="ph-dl-row">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}
