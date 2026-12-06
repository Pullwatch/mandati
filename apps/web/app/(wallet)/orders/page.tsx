"use client";
import Link from "next/link";
import { useState } from "react";
import { formatGel } from "@mandati/shared";
import { answerMockApproval, loadMandate, loadReceipts, solanaTxUrl, verifyLog } from "../../../lib/actions.ts";
import type { Receipt } from "../../../lib/actions.ts";
import type { AuditResult } from "../../../lib/contracts.ts";
import type { Session } from "../../../lib/session.ts";
import { reasonTitle } from "../../../lib/reasons.ts";
import { ORDER_STATUS, UI, formatWhen, shopName, t } from "../../../lib/text.ts";
import { usePoll, useSession } from "../../../components/hooks.ts";
import { ApprovalCard, BlockedReasons } from "../../../components/Reasons.tsx";
import { RevokeButton } from "../../../components/Revoke.tsx";
import { Chip, Failure, Loading, Notice } from "../../../components/ui.tsx";

export default function OrdersPage() {
  const session = useSession();
  if (session === undefined) return <Loading />;
  if (session === null) {
    return (
      <div className="column">
        <h1>{t(UI.ordersHeading)}</h1>
        <p className="lead">{t(UI.needMandate)}</p>
        <Link href="/" className="btn btn-primary">{t(UI.makeMandate)}</Link>
      </div>
    );
  }
  return <Orders key={session.signed.mandate.id} session={session} />;
}

function Orders({ session }: { session: Session }) {
  const version = `${session.signed.mandate.id}:${session.revokedAt}:${session.mockRuns.map((r) => r.runId + r.approval).join()}`;
  const list = usePoll(`receipts:${version}`, () => loadReceipts(session), 3000);
  const mandate = usePoll(`mandate:${version}`, () => loadMandate(session), 5000);
  const receipts = list.data?.receipts ?? [];
  const pending = receipts.filter((r) => r.order.status === "pending_approval");
  const others = receipts.filter((r) => r.order.status !== "pending_approval");

  return (
    <div className="split">
      <div className="intro">
        <h1>{t(UI.ordersHeading)}</h1>
        <AuditCheck key={version} session={session} />
        {mandate.data?.status === "active" ? <RevokeButton session={session} onDone={() => { mandate.refresh(); list.refresh(); }} /> : null}
        {mandate.data && mandate.data.status !== "active" ? <Notice tone="no">{t(mandate.data.status === "revoked" ? UI.revoked : UI.expired)}</Notice> : null}
      </div>

      <div className="stack">
        <Failure error={list.error} onRetry={list.refresh} />
        {!list.data && !list.error ? <Loading /> : null}
        {list.data && !receipts.length ? (
          <div className="empty">
            <p>{t(UI.noOrders)}</p>
            <Link href="/shop" className="btn btn-primary">{t(UI.goShop)}</Link>
          </div>
        ) : null}

        {pending.length ? (
          <section className="group">
            <h2>{t(UI.waiting)}</h2>
            {pending.map((r) => <ReceiptRow key={r.order.id} receipt={r} session={session} />)}
          </section>
        ) : null}
        {others.length ? (
          <section className="group">
            <h2>{t(UI.history)}</h2>
            {others.map((r) => <ReceiptRow key={r.order.id} receipt={r} session={session} />)}
          </section>
        ) : null}

        {session.source === "live" && session.signed.mandate.rails.includes("solana") ? (
          <Link className="ext" href={`/proof?mandate=${session.signed.mandate.id}`}>{t(UI.vaultOnProof)}</Link>
        ) : null}
      </div>
    </div>
  );
}

const holdText = (s: string) => (s in ORDER_STATUS ? t(ORDER_STATUS[s as keyof typeof ORDER_STATUS]) : s);

function ReceiptRow({ receipt, session }: { receipt: Receipt; session: Session }) {
  const { order, reasons, approval, holdStatus, mockRunId } = receipt;
  const status = ORDER_STATUS[order.status];
  const tx = solanaTxUrl(order, session.source);
  const why = approval ? approval.reasons.map((r) => r.code) : reasons;
  const pending = order.status === "pending_approval";
  return (
    <article className={`receipt receipt-${status.tone}`}>
      <header>
        <h3>{shopName(order.merchantId)}</h3>
        <b className="sum">{formatGel(order.amountTetri)}</b>
      </header>
      <p className="meta"><Chip tone={status.tone}>{t(status)}</Chip><time dateTime={order.createdAt}>{formatWhen(order.createdAt)}</time></p>
      {pending ? <ApprovalCard mandate={session.signed.mandate} order={order} reasons={why} expiresAt={approval?.expiresAt} /> : null}
      {order.status === "blocked" ? <BlockedReasons codes={why} /> : null}
      {order.status === "failed" ? <p className="why">{t(UI.railFailed)}</p> : null}
      {!pending && order.status !== "blocked" && why.length ? <p className="why">{why.map(reasonTitle).join(", ")}</p> : null}
      {order.rail === "tbc" && order.railRef ? (
        <p className="rail">{t(UI.bankHold)} ({t(UI.bankSim)}): <code>{order.railRef}</code>{holdStatus ? `, ${holdText(holdStatus)}` : ""}</p>
      ) : null}
      {tx ? <a className="ext" href={tx} target="_blank" rel="noreferrer">{t(UI.solanaTx)}</a> : null}
      {mockRunId && order.status === "pending_approval" ? (
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => answerMockApproval(session, mockRunId, "approved")}>{t(UI.mockApprove)}</button>
          <button type="button" className="btn btn-quiet" onClick={() => answerMockApproval(session, mockRunId, "denied")}>{t(UI.mockDeny)}</button>
        </div>
      ) : null}
      <p className="muted small id">{order.id}</p>
    </article>
  );
}

function AuditCheck({ session }: { session: Session }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AuditResult | null>(null);
  const [error, setError] = useState<unknown>(null);

  async function check() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await verifyLog(session));
    } catch (e) {
      setError(e);
    }
    setBusy(false);
  }

  return (
    <section className="audit">
      <h2>{t(UI.auditTitle)}</h2>
      <p>{t(UI.auditLead)}</p>
      <button type="button" className="btn btn-quiet" onClick={check} disabled={busy}>{busy ? t(UI.verifying) : t(UI.verify)}</button>
      {result ? (
        result.ok ? <Notice tone="ok" title={t(UI.auditOk)}>{session.source === "mock" ? t(UI.auditMock) : null}</Notice>
          : <Notice tone="no" title={t(UI.auditBad)}>{t(UI.entry)} {result.seq}: {result.reason}</Notice>
      ) : null}
      <Failure error={error} />
    </section>
  );
}
