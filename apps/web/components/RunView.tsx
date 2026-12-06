"use client";
import Link from "next/link";
import { formatGel, sumTetri } from "@mandati/shared";
import type { InjectionFlag } from "@mandati/shared";
import { answerMockApproval, loadReceipts } from "../lib/actions.ts";
import type { RunStatus } from "../lib/contracts.ts";
import type { Session } from "../lib/session.ts";
import { ORDER_STATUS, RUN_STATUS, UI, shopName, t } from "../lib/text.ts";
import { usePoll } from "./hooks.ts";
import { ApprovalCard, BlockedReasons } from "./Reasons.tsx";
import { Chip, Notice } from "./ui.tsx";

const STEPS: RunStatus["status"][] = ["planning", "awaiting_approval", "done"];

function Progress({ status }: { status: RunStatus["status"] }) {
  const at = status === "failed" ? -1 : STEPS.indexOf(status);
  return (
    <>
      <ol className="progress">
        {STEPS.map((s, i) => (
          <li key={s} className={i < at || status === "done" ? "past" : i === at ? "now" : ""} aria-current={i === at ? "step" : undefined}>
            {t(RUN_STATUS[s])}
          </li>
        ))}
      </ol>
      {status === "failed" ? <Notice tone="no" title={t(RUN_STATUS.failed)} /> : null}
      <p className="sr-only" role="status">{t(RUN_STATUS[status])}</p>
    </>
  );
}

function Flags({ flags }: { flags: InjectionFlag[] }) {
  if (!flags.length) return null;
  return (
    <section className="flags" aria-labelledby="flags-title">
      <h2 id="flags-title">{t(UI.flagsTitle)}</h2>
      <p>{t(UI.flagsLead)}</p>
      <ul>
        {flags.map((f, i) => (
          // Untrusted shop text: rendered as plain text only, never as a link or markup.
          <li key={i}><q>{f.excerpt}</q></li>
        ))}
      </ul>
    </section>
  );
}

export function RunView({ session, run }: { session: Session; run: RunStatus }) {
  const mock = session.run?.source === "mock";
  // Reason codes live in the Gateway's log, so they are read only when an order needs explaining.
  const unclear = run.orders.filter((o) => o.status === "pending_approval" || o.status === "blocked");
  const why = usePoll(unclear.length ? `why:${run.runId}:${unclear.map((o) => o.id + o.status).join()}` : null, () => loadReceipts(session), 4000);
  return (
    <div className="stack">
      {mock && session.source === "live" ? <Notice tone="wait" title={t(UI.mockTitle)}>{t(UI.mockAgent)}</Notice> : null}
      <Progress status={run.status} />

      {run.status === "awaiting_approval" ? (
        <div className="ask">
          <p>{t(mock ? UI.mockWait : UI.telegramWait)}</p>
          {mock ? (
            <div className="row">
              <button type="button" className="btn btn-primary" onClick={() => answerMockApproval(session, run.runId, "approved")}>{t(UI.mockApprove)}</button>
              <button type="button" className="btn btn-quiet" onClick={() => answerMockApproval(session, run.runId, "denied")}>{t(UI.mockDeny)}</button>
            </div>
          ) : null}
        </div>
      ) : null}

      <Flags flags={run.flags} />

      {run.carts.map((cart) => {
        const order = run.orders.find((o) => o.cartId === cart.id);
        const receipt = why.data?.receipts.find((r) => r.order.id === order?.id);
        const codes = receipt ? (receipt.approval ? receipt.approval.reasons.map((r) => r.code) : receipt.reasons) : [];
        return (
          <section key={cart.id} className="slip" aria-label={shopName(cart.merchantId)}>
            <header>
              <h3>{shopName(cart.merchantId)}</h3>
              {order ? <Chip tone={ORDER_STATUS[order.status].tone}>{t(ORDER_STATUS[order.status])}</Chip> : null}
            </header>
            <ul>
              {cart.items.map((item) => (
                <li key={item.sku}>
                  <span>{item.name}{item.quantity > 1 ? <em> × {item.quantity}</em> : null}</span>
                  <b>{formatGel(item.lineTotalTetri)}</b>
                </li>
              ))}
            </ul>
            <footer><span>{t(UI.total)}</span><b>{formatGel(cart.totalTetri)}</b></footer>
            {order?.status === "pending_approval" ? <ApprovalCard mandate={session.signed.mandate} order={order} reasons={codes} expiresAt={receipt?.approval?.expiresAt} /> : null}
            {order?.status === "blocked" ? <BlockedReasons codes={codes} /> : null}
            {order?.status === "failed" ? <p className="why">{t(UI.railFailed)}</p> : null}
          </section>
        );
      })}

      {run.carts.length > 1 ? (
        <p className="grand"><span>{t(UI.total)}</span><b>{formatGel(sumTetri(run.carts.map((c) => c.totalTetri)))}</b></p>
      ) : null}
      {!run.carts.length && run.status !== "planning" ? <p className="muted">{t(UI.emptyCarts)}</p> : null}

      {run.orders.length ? <Link href="/orders" className="btn btn-quiet">{t(UI.ordersHeading)}</Link> : null}

      {run.log.length ? (
        <details className="log">
          <summary>{t(UI.agentLog)}</summary>
          <ul>{run.log.map((line, i) => <li key={i}>{line}</li>)}</ul>
        </details>
      ) : null}
    </div>
  );
}
