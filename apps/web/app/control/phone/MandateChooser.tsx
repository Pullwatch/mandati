"use client";
// First run (no mandate yet) and "Switch mandate": type or paste an id, or pick the demo / wallet-app mandate.
// The id is checked with the Gateway before it is kept; an unknown id (404) is refused here.
import { useState } from "react";
import type { FormEvent } from "react";
import { maskId } from "./live.ts";
import { parseMandateInput } from "./mandateChoice.ts";
import { BackBar } from "./states.tsx";

export type ChooseOutcome = { ok: true } | { ok: false; message: string };

export function MandateChooser({
  current,
  demoId,
  walletId,
  initialError = null,
  onChoose,
  onCancel,
  onSkip,
}: {
  current: string | null;
  demoId: string | null;
  walletId: string | null;
  initialError?: string | null;
  onChoose: (id: string) => Promise<ChooseOutcome>;
  onCancel?: () => void;
  onSkip?: () => void;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(initialError);
  const [busy, setBusy] = useState<string | null>(null);

  const choose = async (id: string, by: string) => {
    setBusy(by);
    setError(null);
    const r = await onChoose(id);
    setBusy(null);
    if (!r.ok) setError(r.message);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseMandateInput(value);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    void choose(parsed.id, "input");
  };

  return (
    <section className="ph-page ph-chooser" aria-labelledby="ph-choose-title">
      {onCancel ? <BackBar onBack={onCancel} /> : <div className="ph-chooser-top" />}
      <div className="ph-head">
        <p className="ph-brand">Demo Bank <span className="ph-concept">Concept demo</span></p>
        <h1 id="ph-choose-title" className="ph-title">{current ? "Switch mandate" : "Connect a mandate"}</h1>
        <p className="ph-intro">The phone shows one signed mandate: its budget, payments, approvals, vault and audit log.</p>
        {current ? <p className="ph-chooser-current">Now: <code>{current}</code></p> : null}
      </div>

      <form className="ph-chooser-form" onSubmit={submit} noValidate>
        <label className="ph-field-label" htmlFor="ph-mandate-input">Mandate id</label>
        <input
          id="ph-mandate-input"
          className="ph-input"
          type="text"
          inputMode="text"
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          placeholder="mnd_…"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={error ? "ph-mandate-error" : "ph-mandate-hint"}
        />
        <p id="ph-mandate-hint" className="ph-state-note">Paste the id or a link that has ?mandate= in it.</p>
        {error ? <p id="ph-mandate-error" className="ph-field-error" role="alert">{error}</p> : null}
        <button type="submit" className="ph-btn ph-btn-wide" aria-label="Use this mandate" disabled={busy !== null}>
          {busy === "input" ? "Checking…" : "Use this mandate"}
        </button>
      </form>

      <div className="ph-chooser-or">
        <button
          type="button"
          className="ph-btn ph-btn-quiet ph-btn-wide"
          aria-label="Use latest demo mandate"
          aria-describedby="ph-demo-note"
          onClick={() => demoId && choose(demoId, "demo")}
          disabled={!demoId || busy !== null}
        >
          {busy === "demo" ? "Checking…" : "Use latest demo mandate"}
        </button>
        <p id="ph-demo-note" className="ph-state-note">
          {demoId ? <>Demo mandate {maskId(demoId)} (from NEXT_PUBLIC_DEMO_MANDATE_ID).</> : <>Not set: add NEXT_PUBLIC_DEMO_MANDATE_ID to .env and restart.</>}
        </p>
        {walletId && walletId !== current ? (
          <button type="button" className="ph-btn ph-btn-quiet ph-btn-wide" aria-label={`Use the mandate signed in the wallet app (${maskId(walletId)})`} onClick={() => choose(walletId, "wallet")} disabled={busy !== null}>
            {busy === "wallet" ? "Checking…" : `Use the wallet app's mandate ${maskId(walletId)}`}
          </button>
        ) : null}
        {onSkip ? (
          <button type="button" className="ph-link-btn" aria-label="Look around with demo data" onClick={onSkip}>
            Look around with demo data
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** Shown wherever a mandate is needed when the Gateway does not know the chosen id. */
export function MandateNotFound({ id, onChange, compact = false }: { id: string; onChange: () => void; compact?: boolean }) {
  return (
    <div className={`ph-card ph-notfound${compact ? " ph-notfound-compact" : ""}`} role="alert">
      <span className="ph-card-kicker">Mandate not found</span>
      <p className="ph-notfound-text">
        The Gateway does not know <code>{id}</code>. It may be a typo, or the Gateway&apos;s data was reset.
      </p>
      <button type="button" className="ph-btn" aria-label="Change mandate" onClick={onChange}>Change mandate</button>
    </div>
  );
}
