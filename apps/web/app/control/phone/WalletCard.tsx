"use client";
// The Mandate wallet card: live from the Gateway when a mandate is connected, else labelled demo data.
import { formatGel } from "@mandati/shared";
import { DEMO, STATUS_LABELS, maskedAccount, remainingTetri } from "./demoData.ts";
import type { Load, WalletModel } from "./live.ts";
import { maskId } from "./live.ts";
import { HOSTED_DEMO } from "../../../lib/hostedRoutes.ts";

export type WalletState = { kind: "demo"; note: string } | { kind: "live"; load: Load<WalletModel> };

type Shown = { owner: string; status: string; statusKey: string; remaining: number; budget: number; account: string; stepUp: number; source: string };

function demoShown(): Shown {
  return {
    owner: DEMO.owner.name,
    status: STATUS_LABELS[DEMO.mandate.status],
    statusKey: DEMO.mandate.status,
    remaining: remainingTetri(),
    budget: DEMO.mandate.budgetTetri,
    account: maskedAccount(),
    stepUp: DEMO.mandate.stepUpTetri,
    source: "Demo data",
  };
}

function liveShown(w: WalletModel): Shown {
  return {
    owner: w.owner,
    status: w.statusLabel,
    statusKey: w.status,
    remaining: w.remainingTetri,
    budget: w.budgetTetri,
    account: `Mandate ${maskId(w.mandateId)}`,
    stepUp: w.stepUpTetri,
    source: HOSTED_DEMO ? "Demo data" : "Live",
  };
}

export function WalletCard({ wallet, onOpen, onRetry }: { wallet: WalletState; onOpen: () => void; onRetry: () => void }) {
  if (wallet.kind === "live" && wallet.load.state === "loading") {
    return (
      <div className="ph-card ph-wallet ph-wallet-loading" role="status" aria-busy="true">
        <span className="ph-card-kicker">Mandate wallet</span>
        <span className="ph-skel ph-skel-lg" aria-hidden="true" />
        <span className="ph-skel" aria-hidden="true" />
        <span className="ph-state-note">Loading mandate from the Gateway…</span>
      </div>
    );
  }
  if (wallet.kind === "live" && wallet.load.state === "error") {
    return (
      <div className="ph-card ph-wallet">
        <span className="ph-card-kicker">Mandate wallet</span>
        <p className="ph-wallet-err" role="alert">{wallet.load.message}</p>
        <button type="button" className="ph-btn" aria-label="Retry loading the mandate" onClick={onRetry}>Retry</button>
      </div>
    );
  }
  const s = wallet.kind === "live" && wallet.load.state === "ok" ? liveShown(wallet.load.data) : demoShown();
  const leftPct = s.budget > 0 ? Math.max(0, Math.min(100, (s.remaining / s.budget) * 100)) : 0;
  const note = wallet.kind === "demo" ? wallet.note : "";
  return (
    <button
      type="button"
      className="ph-card ph-wallet"
      aria-label={`Mandate wallet, ${s.owner}: ${formatGel(s.remaining)} left of ${formatGel(s.budget)}, ${s.status}, ${s.account}, ${s.source}`}
      onClick={onOpen}
    >
      <span className="ph-wallet-top" aria-hidden="true">
        <span className="ph-card-kicker">
          Mandate wallet <span className={`ph-src ph-src-${s.source === "Live" ? "live" : "demo"}`}>{s.source}</span>
        </span>
        <span className={`ph-chip ph-chip-${s.statusKey}`}>{s.status}</span>
      </span>
      <span className="ph-wallet-owner" aria-hidden="true">{s.owner}</span>
      <span className="ph-wallet-amount" aria-hidden="true">
        {formatGel(s.remaining)}
        <span className="ph-wallet-of"> of {formatGel(s.budget)}</span>
      </span>
      <span className="ph-meter" aria-hidden="true">
        <span style={{ width: `${leftPct}%` }} />
      </span>
      <span className="ph-wallet-foot" aria-hidden="true">
        <span>{s.account}</span>
        <span>Approval above {formatGel(s.stepUp)}</span>
      </span>
      {note ? <span className="ph-wallet-note" aria-hidden="true">{note}</span> : null}
    </button>
  );
}
