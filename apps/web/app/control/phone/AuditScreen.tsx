"use client";
// Audit: the hash-chained log for the mandate, with "Verify chain" (Gateway /audit/verify + a check on this phone).
import { useEffect, useRef, useState } from "react";
import type { AuditModel, VerifyResult } from "./audit.ts";
import { CHECK_REASON, brokenSeq } from "./audit.ts";
import type { Load } from "./live.ts";
import { BackBar, EmptyBlock, ErrorBlock, LoadingBlock } from "./states.tsx";

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function AuditScreen({
  load,
  onBack,
  onRetry,
  onVerify,
  initialVerify = null,
}: {
  load: Load<AuditModel> | null;
  onBack: () => void;
  onRetry: () => void;
  onVerify: (entries: AuditModel["entries"]) => Promise<VerifyResult>;
  initialVerify?: VerifyResult | null;
}) {
  const [verify, setVerify] = useState<VerifyResult | null>(initialVerify);
  const [checking, setChecking] = useState(false);
  const data = load?.state === "ok" ? load.data : null;
  const broken = brokenSeq(verify);
  const list = useRef<HTMLOListElement>(null);

  // A new list invalidates the previous verdict.
  useEffect(() => {
    if (data && !initialVerify) setVerify(null);
  }, [data, initialVerify]);

  useEffect(() => {
    if (broken !== null) list.current?.querySelector(`[data-seq="${broken}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [broken]);

  const run = async () => {
    if (!data) return;
    setChecking(true);
    setVerify(await onVerify(data.entries));
    setChecking(false);
  };

  return (
    <section className="ph-page" aria-labelledby="ph-audit-title">
      <BackBar onBack={onBack} />
      <h1 id="ph-audit-title" className="ph-title ph-title-pad">Audit log</h1>
      <p className="ph-apr-how">Every step is chained to the one before it, back to the signed mandate.</p>
      {!load ? (
        <EmptyBlock title="No mandate connected" note="Sign a mandate in the wallet app on this device, or open this page with ?mandate=mnd_…" />
      ) : load.state === "loading" ? (
        <LoadingBlock label="Loading audit log…" />
      ) : load.state === "error" ? (
        <ErrorBlock message={load.message} onRetry={onRetry} />
      ) : (
        <>
          <div className="ph-verify">
            <button type="button" className="ph-btn" aria-label="Verify chain" onClick={run} disabled={checking || load.data.rows.length === 0}>
              {checking ? "Checking…" : "Verify chain"}
            </button>
            <div aria-live="polite">{verify ? <VerifyBox r={verify} /> : null}</div>
          </div>
          {load.data.rows.length === 0 ? (
            <EmptyBlock title="No entries yet" />
          ) : (
            <ol className="ph-audit" ref={list} aria-label="Audit entries">
              {load.data.rows.map((r) => (
                <li key={r.seq} data-seq={r.seq} className={`ph-audit-row${broken === r.seq ? " is-broken" : ""}`} aria-current={broken === r.seq ? "true" : undefined}>
                  <span className="ph-audit-seq" aria-hidden="true">#{r.seq}</span>
                  <span className="ph-audit-main">
                    <span className="ph-audit-type">{r.type}</span>
                    {r.summary ? <span className="ph-audit-sum">{r.summary}</span> : null}
                    <span className="ph-audit-meta">{when(r.at)} · {r.hash}…</span>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}

function VerifyBox({ r }: { r: VerifyResult }) {
  if (r.state === "error") return <p className="ph-verify-res is-bad" role="alert">Could not verify: {r.message}</p>;
  const g = r.gateway;
  const local =
    r.local === "unavailable"
      ? "Not re-checked on this phone (needs localhost or HTTPS)."
      : r.local.ok
        ? "Re-checked on this phone: intact."
        : `Re-checked on this phone: broken at entry #${r.local.seq}, ${CHECK_REASON[r.local.reason] ?? r.local.reason}.`;
  return (
    <div className={`ph-verify-res ${g.ok && (r.local === "unavailable" || r.local.ok) ? "is-ok" : "is-bad"}`} role="status">
      <p className="ph-verify-head">
        {g.ok ? `Chain intact · ${r.entries} entries` : `Broken at entry #${g.seq}: ${CHECK_REASON[g.reason] ?? g.reason}`}
      </p>
      <p>Gateway: {g.ok ? "OK" : "failed"}. {local}</p>
    </div>
  );
}
