"use client";
// Revoke: confirm in a bottom sheet, then POST /mandates/:id/revoke and show what happened on both locks.
import { useState } from "react";
import { formatGel } from "@mandati/shared";
import { BottomSheet } from "./BottomSheet.tsx";
import type { Load, WalletModel } from "./live.ts";
import type { RevokeResult } from "./revoke.ts";
import { vaultLine } from "./revoke.ts";
import { BackBar, EmptyBlock, ErrorBlock, LoadingBlock } from "./states.tsx";

export function RevokeScreen({
  load,
  onBack,
  onRetry,
  onRevoke,
  initialResult = null,
  initialSheet = false,
}: {
  load: Load<WalletModel> | null;
  onBack: () => void;
  onRetry: () => void;
  onRevoke: () => Promise<RevokeResult>;
  initialResult?: RevokeResult | null;
  initialSheet?: boolean;
}) {
  const [sheet, setSheet] = useState(initialSheet);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RevokeResult | null>(initialResult);

  const confirm = async () => {
    setBusy(true);
    const r = await onRevoke();
    setBusy(false);
    setResult(r);
    if (r.state === "done") setSheet(false);
  };

  const w = load?.state === "ok" ? load.data : null;
  const usesSolana = w?.rails.includes("solana") ?? false;
  // After a revoke, offer the vault retry only when lock #2 is not confirmed closed.
  const vaultOpen = result?.state === "done" ? result.vault === "not_revoked" || result.vault === "unchecked" : true;

  return (
    <section className="ph-page" aria-labelledby="ph-revoke-title">
      <BackBar onBack={onBack} />
      <h1 id="ph-revoke-title" className="ph-title ph-title-pad">Revoke mandate</h1>
      <p className="ph-apr-how">Stops the agent at once: the Gateway refuses every new payment, and the Solana vault is closed on-chain.</p>

      {!load ? (
        <EmptyBlock title="No mandate connected" note="Sign a mandate in the wallet app on this device, or open this page with ?mandate=mnd_…" />
      ) : load.state === "loading" ? (
        <LoadingBlock label="Loading mandate…" />
      ) : load.state === "error" ? (
        <ErrorBlock message={load.message} onRetry={onRetry} />
      ) : (
        <>
          <dl className="ph-dl">
            <div className="ph-dl-row"><dt>Owner</dt><dd>{load.data.owner}</dd></div>
            <div className="ph-dl-row"><dt>Status</dt><dd>{load.data.statusLabel}</dd></div>
            <div className="ph-dl-row"><dt>Remaining</dt><dd>{formatGel(load.data.remainingTetri)}</dd></div>
            <div className="ph-dl-row"><dt>On hold</dt><dd>{formatGel(load.data.heldTetri)}</dd></div>
          </dl>

          <div aria-live="polite">{result ? <ResultBox r={result} /> : null}</div>

          <div className="ph-revoke-actions">
            {load.data.status === "active" ? (
              <button type="button" className="ph-btn ph-btn-danger" aria-label="Revoke mandate…" onClick={() => setSheet(true)}>
                Revoke mandate…
              </button>
            ) : usesSolana && load.data.status === "revoked" && vaultOpen ? (
              <button type="button" className="ph-btn ph-btn-quiet" aria-label="Retry the vault revoke" onClick={confirm} disabled={busy}>
                {busy ? "Retrying…" : "Retry the vault revoke"}
              </button>
            ) : null}
          </div>
        </>
      )}

      <BottomSheet title="Revoke this mandate?" open={sheet} busy={busy} onClose={() => setSheet(false)}>
        <ul className="ph-sheet-list">
          <li>The agent can no longer pay. This cannot be undone.</li>
          {usesSolana ? <li>The Solana vault is revoked on-chain too.</li> : null}
          <li>Payments already on hold at the bank stay on hold.</li>
        </ul>
        {result?.state === "error" ? <p className="ph-sheet-err" role="alert">{result.message}</p> : null}
        <div className="ph-sheet-actions">
          <button type="button" className="ph-btn ph-btn-danger ph-btn-wide" aria-label="Yes, revoke" onClick={confirm} disabled={busy}>
            {busy ? "Revoking…" : "Yes, revoke"}
          </button>
          <button type="button" className="ph-btn ph-btn-quiet ph-btn-wide" aria-label="Cancel" data-autofocus onClick={() => setSheet(false)} disabled={busy}>
            Cancel
          </button>
        </div>
      </BottomSheet>
    </section>
  );
}

function ResultBox({ r }: { r: RevokeResult }) {
  if (r.state === "error") return <p className="ph-verify-res is-bad" role="alert">Not revoked: {r.message}</p>;
  return (
    <div className={`ph-verify-res ${r.vault === "not_revoked" || r.vault === "unchecked" ? "is-bad" : "is-ok"}`} role="status">
      <p className="ph-verify-head">Mandate revoked</p>
      <p>Gateway: every new payment is refused.</p>
      <p>{vaultLine(r.vault)}</p>
      {r.heldOnBank > 0 ? <p>{r.heldOnBank === 1 ? "1 bank hold stays" : `${r.heldOnBank} bank holds stay`} in place (not released automatically).</p> : null}
      {r.pendingApprovals > 0 ? <p>{r.pendingApprovals === 1 ? "1 waiting approval" : `${r.pendingApprovals} waiting approvals`} will be refused if approved.</p> : null}
    </div>
  );
}
