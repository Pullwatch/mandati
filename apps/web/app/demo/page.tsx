"use client";
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ApprovalCard } from "../../components/Reasons.tsx";
import { Loading, Notice } from "../../components/ui.tsx";
import { api } from "../../lib/actions.ts";
import { afterApproval, allowStep, auditStep, badgeOf, blockedStep, revokeStep, signStep, skipApproval, stepUpStep } from "../../lib/demo.ts";
import type { DemoMandate, StepResult } from "../../lib/demo.ts";
import { BADGE, CHECK, DEMO, STEPS } from "../../lib/demoText.ts";
import { t } from "../../lib/text.ts";
import { runVersus } from "../../lib/versus/client.ts";

type State = { mandate: DemoMandate | null; results: (StepResult | null)[]; extraIds: string[]; startedAt: number | null };

const EMPTY: State = { mandate: null, results: STEPS.map(() => null), extraIds: [], startedAt: null };
const KEY = "mandati.demo.v1";

/** Kept for this tab, so a visit to the proof page and back does not lose the run. */
function restore(): State {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as State | null;
    return saved && Array.isArray(saved.results) && saved.results.length === STEPS.length ? saved : EMPTY;
  } catch {
    return EMPTY;
  }
}

const never = () => () => {};

export default function DemoPage() {
  // The stored run exists only in the browser, so nothing is drawn from it on the server.
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  return inBrowser ? <Story /> : <Loading />;
}

function Story() {
  const [state, setState] = useState<State>(restore);
  const [busy, setBusy] = useState<number | null>(null);
  const [pressError, setPressError] = useState<string | null>(null);
  const [botMock, setBotMock] = useState<boolean | null>(null);
  const waiting = state.results[2]?.waiting;

  useEffect(() => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      // private window: the run is kept in memory only
    }
  }, [state]);

  const put = (i: number, result: StepResult, patch: Partial<State> = {}) =>
    setState((s) => ({ ...s, ...patch, results: s.results.map((r, n) => (n === i ? result : r)) }));

  // While the STEP_UP waits, watch the order: the answer may come from Telegram.
  useEffect(() => {
    const result = state.results[2];
    if (!result?.waiting) return;
    let alive = true;
    const tick = async () => {
      const next = await afterApproval(api, result).catch(() => result);
      if (alive && next !== result) put(2, next);
    };
    const timer = setInterval(() => void tick(), 1500);
    fetch("/api/status", { cache: "no-store" })
      .then((r) => r.json())
      .then((s: { parts?: { id: string; state: string }[] }) => alive && setBotMock(s.parts?.find((p) => p.id === "approver")?.state === "mock"))
      .catch(() => alive && setBotMock(false));
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [state.results[2]]);

  async function run(i: number) {
    setBusy(i);
    setPressError(null);
    // Re-running a step makes the later ones stale.
    setState((s) => ({ ...s, results: s.results.map((r, n) => (n >= i ? null : r)) }));
    if (i === 0) {
      const { result, mandate } = await signStep(api);
      setState({ ...EMPTY, mandate, startedAt: Date.now(), results: EMPTY.results.map((r, n) => (n === 0 ? result : r)) });
    } else if (i === 3) {
      const { result, mandateIds } = await blockedStep(() => runVersus("over-cap"));
      put(i, result, { extraIds: mandateIds });
    } else if (state.mandate) {
      const step = [allowStep, stepUpStep, undefined, revokeStep, auditStep][i - 1]!;
      put(i, await step(api, state.mandate));
    }
    setBusy(null);
  }

  async function press(approve: boolean) {
    if (!waiting) return;
    setPressError(null);
    try {
      const res = await fetch("/api/demo/press", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalId: waiting.approvalId, approve }) });
      if (!res.ok) {
        const body = (await res.json().catch(() => undefined)) as { error?: { message?: string } } | undefined;
        setPressError(body?.error?.message ?? `HTTP ${res.status}`);
      }
    } catch {
      setPressError("the web server did not answer");
    }
  }

  const reachable = (i: number) => i === 0 || (!!state.mandate && state.results[i - 1] !== null && !state.results[i - 1]?.waiting);
  const finished = state.results[5] !== null;

  return (
    <div className="demo">
      <header className="demo-head">
        <h1>{t(DEMO.heading)}<small lang="en">{DEMO.heading.en}</small></h1>
        <p className="lead">{t(DEMO.lead)}<small lang="en">{DEMO.lead.en}</small></p>
        <p className="notice notice-wait"><span>{t(DEMO.honesty)}</span><span className="small" lang="en">{DEMO.honesty.en}</span></p>
        <div className="row between">
          {state.startedAt ? <Clock since={state.startedAt} stopped={finished} /> : <span />}
          <button type="button" className="btn btn-quiet" disabled={busy !== null || !state.startedAt} onClick={() => setState(EMPTY)}>{t(DEMO.restart)}</button>
        </div>
      </header>

      <ol className="demo-steps">
        {STEPS.map((step, i) => {
          const result = state.results[i];
          const badge = result ? BADGE[badgeOf(result)] : null;
          const current = i === state.results.findIndex((r) => r === null || !!r.waiting);
          return (
            <li key={i} className={`sheet demo-step${current ? " demo-current" : ""}${badge ? ` demo-tone-${badge.tone}` : ""}`} aria-current={current ? "step" : undefined}>
              <div className="demo-step-head">
                <span className="demo-no" aria-hidden="true">{i + 1}</span>
                <h2>{t(step.title)}<small lang="en">{step.title.en}</small></h2>
              </div>
              <p>{t(step.story)}<small lang="en">{step.story.en}</small></p>
              {i === 3 ? <p className="muted small">{t(DEMO.separate)}</p> : null}

              <div role="status">
                {badge ? <p className={`demo-badge notice-${badge.tone}`}>{t(badge)}<small lang="en">{badge.en}</small></p> : null}
              </div>
              {result ? (
                <ul className="demo-checks">
                  {result.checks.map((c, n) => (
                    <li key={n} className={`demo-check demo-check-${c.status}`}>
                      <b lang="en">{CHECK[c.status]}</b>
                      <span>{t(c.label)}<small lang="en">{c.label.en}</small>{c.detail ? <small className="demo-detail">{c.detail}</small> : null}</span>
                    </li>
                  ))}
                </ul>
              ) : null}

              {i === 2 && result?.waiting && state.mandate ? (
                <div className="stack">
                  <ApprovalCard mandate={state.mandate.signed.mandate} order={result.waiting} reasons={result.waiting.reasons} expiresAt={result.waiting.expiresAt} />
                  {botMock ? (
                    <>
                      <div className="row">
                        <button type="button" className="btn btn-primary" onClick={() => void press(true)}>{t(DEMO.mockPress)}</button>
                        <button type="button" className="btn btn-quiet" onClick={() => void press(false)}>{t(DEMO.mockDeny)}</button>
                      </div>
                      <p className="muted small">{t(DEMO.mockNote)}</p>
                    </>
                  ) : botMock === false ? <p className="muted">{t(DEMO.realWait)}</p> : null}
                  {pressError ? <Notice tone="no" title={t(DEMO.pressFailed)}><span lang="en">{pressError}</span></Notice> : null}
                  <button type="button" className="btn btn-link" onClick={() => put(2, skipApproval(result, DEMO.skipped.en))}>{t(DEMO.skip)}</button>
                </div>
              ) : null}

              <button type="button" className={`btn ${current ? "btn-primary btn-sign" : "btn-quiet"}`} disabled={busy !== null || !reachable(i)} onClick={() => void run(i)}>
                {busy === i ? t(DEMO.running) : `${t(result ? DEMO.again : DEMO.run)} · ${(result ? DEMO.again : DEMO.run).en}`}
              </button>
              {!reachable(i) && !result ? <p className="muted small">{t(DEMO.locked)}</p> : null}
              {i === 3 ? state.extraIds.map((id, n) => <Link key={id} className="ext" href={`/proof?mandate=${id}`}>{t(DEMO.proof)} ({n + 1})</Link>) : null}
              {i === 5 && result && state.mandate ? <Link className="ext" href={`/proof?mandate=${state.mandate.signed.mandate.id}`}>{t(DEMO.proof)}</Link> : null}
            </li>
          );
        })}
      </ol>

      <p className="row">
        <Link className="ext" href="/versus">{t(DEMO.versus)}</Link>
        <Link className="ext" href="/attack-lab">{t(DEMO.lab)}</Link>
      </p>
    </div>
  );
}

function Clock({ since, stopped }: { since: number; stopped: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (stopped) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [stopped]);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return <p className="demo-clock">{t(DEMO.elapsed)} <b>{Math.floor(s / 60)}:{String(s % 60).padStart(2, "0")}</b></p>;
}
