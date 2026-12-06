"use client";
import Link from "next/link";
import { useState } from "react";
import type { FormEvent } from "react";
import { formatGel } from "@mandati/shared";
import { loadMandate, loadRun, startRun } from "../../../lib/actions.ts";
import { ServiceError } from "../../../lib/api.ts";
import type { RunStatus } from "../../../lib/contracts.ts";
import type { Session } from "../../../lib/session.ts";
import { UI, t } from "../../../lib/text.ts";
import { usePoll, useSession } from "../../../components/hooks.ts";
import { CartPicker } from "../../../components/CartPicker.tsx";
import { CART } from "../../../lib/cartText.ts";
import { RunView } from "../../../components/RunView.tsx";
import { EmptyArt, Failure, Loading, Notice, PageHead } from "../../../components/ui.tsx";

export default function ShopPage() {
  const session = useSession();
  if (session === undefined) return <Loading />;
  if (session === null) {
    return (
      <div className="page">
        <PageHead title={t(UI.shopHeading)} sub={t(UI.shopLead)} action={<Link href="/" className="btn btn-primary">{t(UI.makeMandate)}</Link>} />
        <div className="empty"><EmptyArt /><p>{t(UI.needMandate)}</p></div>
      </div>
    );
  }
  return <Shop key={session.signed.mandate.id} session={session} />;
}

function Shop({ session }: { session: Session }) {
  const [text, setText] = useState(session.run?.request ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [finished, setFinished] = useState<string | null>(null);
  const mandate = usePoll(`mandate:${session.signed.mandate.id}:${session.revokedAt}`, () => loadMandate(session), 5000);

  const run = session.run;
  // A mock approval changes the session, so it is part of the key.
  const answer = session.mockRuns.find((r) => r.runId === run?.runId)?.approval ?? "";
  const polled = usePoll<RunStatus | null>(
    run ? `run:${run.runId}:${answer}` : null,
    async () => {
      const status = await loadRun(session);
      if (status && (status.status === "done" || status.status === "failed")) setFinished(status.runId);
      return status;
    },
    run && finished === run.runId ? null : 1500,
  );

  const inactive = mandate.data !== undefined && mandate.data.status !== "active";
  const gone = polled.error instanceof ServiceError && polled.error.status === 404;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await startRun(session, text.trim());
      setFinished(null);
    } catch (err) {
      setError(err);
    }
    setBusy(false);
  }

  return (
    <div className="page">
      <PageHead
        title={t(UI.shopHeading)}
        sub={t(UI.shopLead)}
        action={mandate.data ? <p className="balance"><span>{t(UI.left)}</span><b>{formatGel(mandate.data.remainingBudgetTetri)}</b></p> : null}
      />

      <div className="stack shop-body">
        {inactive ? <Notice tone="no">{t(UI.needActive)}</Notice> : null}
        <CartPicker mandate={session.signed.mandate} remainingTetri={mandate.data?.remainingBudgetTetri} disabled={inactive} onRequest={setText} />
        <form className="composer" onSubmit={submit}>
          <details>
            <summary>{t(CART.editRequest)}</summary>
            <label htmlFor="request" className="sr-only">{t(UI.requestLabel)}</label>
            <textarea id="request" rows={4} maxLength={1000} value={text} placeholder={t(UI.requestExample)} onChange={(e) => setText(e.target.value)} />
            <p className="muted small">{t(CART.notNow)}</p>
            <button type="button" className="btn btn-link" onClick={() => setText(t(UI.requestExample))}>{t(UI.useExample)}</button>
          </details>
          <div className="row between">
            <span className="chip chip-idle">{t(CART.oneTime)}</span>
            <button type="submit" className="btn btn-primary" disabled={busy || inactive || !text.trim()}>{busy ? t(UI.sending) : t(UI.send)}</button>
          </div>
        </form>
        <Failure error={error} />
        {gone ? <Notice tone="wait">{t(UI.runLost)}</Notice> : <Failure error={polled.error} onRetry={polled.refresh} />}
        <Failure error={mandate.error} onRetry={mandate.refresh} />
        {polled.data ? <RunView session={session} run={polled.data} /> : run && !polled.error ? <Loading /> : null}
        {!run ? <div className="empty"><EmptyArt /><p>{t(UI.noRun)}</p></div> : null}
      </div>
    </div>
  );
}
