"use client";
// Shop: ask the agent in plain words, then follow the run: one card per shop with the Gateway decision.
// Shop text (flag excerpts) is raw and hostile: it is only ever rendered as React text, never as HTML.
import { useState } from "react";
import type { FormEvent } from "react";
import { formatGel } from "@mandati/shared";
import { HOSTED_TEXT } from "../../../lib/hostedDemo.ts";
import { HOSTED_DEMO } from "../../../lib/hostedRoutes.ts";
import { GlyphIcon } from "./icons.tsx";
import { DECISION_LABEL, MAX_REQUEST, MODE_LABEL } from "./shop.ts";
import type { ShopCart, ShopRun, StartResult, StepMode } from "./shop.ts";
import type { Polled } from "./usePoll.ts";
import { BackBar, EmptyBlock, ErrorBlock, LoadingBlock } from "./states.tsx";

export const SHOP_EXAMPLES: readonly string[] = ["მჭირდება პარაცეტამოლი და პური", "Paracetamol, vitamin C, bread and milk"];

export type ShopRunState = { request: string; polled: Polled<ShopRun> | null } | null;

export function ShopScreen({
  mandateId,
  inactive,
  run,
  onStart,
  onRefresh,
  onBack,
}: {
  mandateId: string | null;
  /** The mandate is revoked or expired: the agent cannot buy. */
  inactive: boolean;
  run: ShopRunState;
  onStart: (request: string) => Promise<StartResult>;
  onRefresh: () => void;
  onBack: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = run?.polled?.load.state === "ok" ? !run.polled.load.data.terminal : run !== null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await onStart(text);
    setBusy(false);
    if (!r.ok) setError(r.message);
  };

  return (
    <section className="ph-page" aria-labelledby="ph-shop-title">
      <BackBar onBack={onBack} />
      <header className="ph-page-head ph-page-head-tight">
        <div>
          <p className="ph-brand">Demo Bank <span className="ph-concept">Concept demo</span></p>
          <h1 id="ph-shop-title" className="ph-title">Shop with agent</h1>
        </div>
      </header>
      {!mandateId ? (
        <EmptyBlock title="No mandate connected" note="The agent can only buy under a signed mandate. Switch mandate under More." />
      ) : (
        <>
          <p className="ph-intro ph-title-pad">Say what you need. The agent plans a basket in the demo shops (MOCK); every payment still goes through the Gateway.</p>
          {HOSTED_DEMO ? <p className="ph-live-note ph-title-pad"><span className="ph-src ph-src-demo">{HOSTED_TEXT.badge.en}</span> A recorded run: no model, shop or bank is called.</p> : null}
          <form className="ph-shop-form" onSubmit={submit}>
            <label className="ph-field-label" htmlFor="ph-shop-request">What should the agent buy?</label>
            <textarea
              id="ph-shop-request"
              className="ph-input ph-shop-text"
              rows={3}
              maxLength={MAX_REQUEST}
              value={text}
              disabled={inactive}
              placeholder={SHOP_EXAMPLES[0]}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="ph-shop-examples">
              {SHOP_EXAMPLES.map((ex) => (
                <button key={ex} type="button" className="ph-chip ph-shop-example" aria-label={`Use example: ${ex}`} disabled={inactive} onClick={() => setText(ex)}>
                  {ex}
                </button>
              ))}
            </div>
            {inactive ? <p className="ph-field-error" role="alert">This mandate is not active: the agent cannot buy.</p> : null}
            {error ? <p className="ph-field-error" role="alert">{error}</p> : null}
            <button type="submit" className="ph-btn ph-btn-wide" aria-label="Send to agent" disabled={busy || inactive || running || !text.trim()}>
              {busy ? "Sending…" : running ? "Agent is working…" : "Send to agent"}
            </button>
          </form>
          {run ? <RunBody run={run} onRefresh={onRefresh} /> : null}
        </>
      )}
    </section>
  );
}

function RunBody({ run, onRefresh }: { run: NonNullable<ShopRunState>; onRefresh: () => void }) {
  const p = run.polled;
  if (!p || p.load.state === "loading") return <LoadingBlock label="Agent is reading the shops…" />;
  if (p.load.state === "error") return <ErrorBlock message={p.load.message} onRetry={onRefresh} />;
  const r = p.load.data;
  return (
    <div className="ph-shop-run" aria-live="polite">
      <h2 className="ph-group">This request</h2>
      <p className="ph-shop-request">{run.request}</p>
      <p className={`ph-shop-phase ph-shop-phase-${r.phase}`} role="status">
        {r.terminal ? null : <span className="ph-spinner ph-spinner-sm" aria-hidden="true" />}
        <span>{r.phaseLabel}</span>
      </p>
      {p.stale ? <p className="ph-stale" role="alert">Showing the last update: {p.stale}</p> : null}

      <h2 className="ph-group">How it was decided</h2>
      <dl className="ph-dl">
        <ModeRow name="Planner" mode={r.planner} />
        {r.extractors.map((x) => <ModeRow key={x.merchant} name={`Reading ${x.merchant}`} mode={x.mode} />)}
      </dl>

      <h2 className="ph-group">Carts{r.carts.length ? ` · ${formatGel(r.totalTetri)}` : ""}</h2>
      {r.carts.length === 0 ? (
        <EmptyBlock title={r.terminal ? "No cart" : "Planning…"} note={r.terminal ? r.log[r.log.length - 1] : undefined} />
      ) : (
        <ul className="ph-pay-list" aria-label="Carts">
          {r.carts.map((c) => <CartCard key={c.cartId} cart={c} />)}
        </ul>
      )}

      {r.flags.length ? (
        <>
          <h2 className="ph-group">Shop text the agent refused</h2>
          <p className="ph-intro ph-title-pad">Raw shop text, shown as plain text. Nothing was bought because of it.</p>
          <ul className="ph-dl ph-ud-list" aria-label="Flagged shop text">
            {r.flags.map((f, i) => (
              <li key={i} className="ph-ud-item">
                <span className="ph-ud-item-top">
                  <span className="ph-ud-item-title">{f.merchant} · {f.where}</span>
                  <span className="ph-state-chip ph-tone-bad">{f.kind}</span>
                </span>
                {/* Plain text only: React escapes it. Never dangerouslySetInnerHTML. */}
                <span className="ph-ud-item-note ph-shop-excerpt">{f.excerpt}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <button type="button" className="ph-btn ph-btn-quiet ph-shop-refresh" aria-label="Refresh run" onClick={onRefresh} disabled={p.refreshing}>
        <GlyphIcon name="refresh" />
      </button>
    </div>
  );
}

function ModeRow({ name, mode }: { name: string; mode: StepMode | null }) {
  return (
    <div className="ph-dl-row">
      <dt>{name}</dt>
      <dd>
        <span className={`ph-state-chip ${mode === "api" ? "ph-tone-ok" : mode === "rules-fallback" ? "ph-tone-wait" : "ph-tone-muted"}`}>{mode ? MODE_LABEL[mode] : "…"}</span>
      </dd>
    </div>
  );
}

function CartCard({ cart }: { cart: ShopCart }) {
  const d = cart.decision ? DECISION_LABEL[cart.decision] : null;
  return (
    <li className="ph-pay" aria-label={cart.label}>
      <span className="ph-pay-main" aria-hidden="true">
        <span className="ph-pay-merchant">{cart.merchant}</span>
        <span className="ph-pay-amount">{cart.total}</span>
      </span>
      <ul className="ph-shop-items" aria-hidden="true">
        {cart.items.map((i) => (
          <li key={i.sku}><span>{i.qty} × {i.name}</span><span>{i.line}</span></li>
        ))}
      </ul>
      <span className="ph-pay-meta" aria-hidden="true">
        {d ? <span className={`ph-state-chip ph-tone-${d.tone}`}>{d.label}</span> : null}
        <span className={`ph-state-chip ph-tone-${cart.waitingTelegram ? "wait" : cart.tone}`}>{cart.statusLabel}</span>
      </span>
      {cart.waitingTelegram ? <p className="ph-shop-wait">{HOSTED_DEMO ? "Open the Approvals tab and approve or deny (demo). This card updates by itself." : "Open Telegram and approve or deny. This card updates by itself."}</p> : null}
    </li>
  );
}
