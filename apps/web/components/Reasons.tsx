"use client";
import { DemoApproveButtons } from "./HostedDemo.tsx";
import type { IntentMandate } from "@mandati/shared";
import { ASK, explainAsk } from "../lib/explain.ts";
import { REASON_INFO, isReason } from "../lib/reasons.ts";
import { UI, formatWhen, t } from "../lib/text.ts";
import type { Text } from "../lib/text.ts";

/** Georgian first, the same sentence in English under it. */
function Both({ x }: { x: Text }) {
  return (
    <>
      <span>{t(x)}</span>
      {x.en === x.ka ? null : <small lang="en">{x.en}</small>}
    </>
  );
}

/** What happened, why, and what to do, for each reason a payment was refused. */
export function BlockedReasons({ codes }: { codes: readonly string[] }) {
  if (!codes.length) return null;
  return (
    <ul className="reasons">
      {codes.map((code) => (
        <li key={code} className="reason-card">
          {isReason(code) ? (
            <>
              <p className="reason-title"><Both x={REASON_INFO[code].title} /></p>
              <p><Both x={REASON_INFO[code].why} /></p>
              <p><Both x={REASON_INFO[code].next} /></p>
            </>
          ) : null}
          <p><code>{code}</code></p>
        </li>
      ))}
    </ul>
  );
}

type AskProps = { mandate: IntentMandate; order: { amountTetri: number; merchantId: string; approvalId?: string | undefined }; reasons: readonly string[]; expiresAt?: string | undefined };

export function ApprovalCard({ mandate, order, reasons, expiresAt }: AskProps) {
  const x = explainAsk(mandate, order, reasons);
  return (
    <section className="why-card" aria-label={t(ASK.heading)}>
      <h4><Both x={ASK.heading} /></h4>
      <p className="why-sum"><b>{x.amount}</b> {x.shop}</p>
      {x.recipient ? <p className="small">{t(ASK.forWhom)}: {x.recipient}</p> : null}
      <ul>{x.points.map((p, i) => <li key={i}><Both x={p} /></li>)}</ul>
      <dl>
        <div><dt>{t(ASK.yesHead)}</dt><dd><Both x={ASK.yes} /></dd></div>
        <div><dt>{t(ASK.noHead)}</dt><dd><Both x={ASK.no} /></dd></div>
      </dl>
      <DemoApproveButtons approvalId={order.approvalId} />
      {expiresAt ? <p className="why-until"><b>{t(UI.answerBy)} {formatWhen(expiresAt)}</b><Both x={ASK.silence} /></p> : null}
      <p className="muted small">{reasons.map((r) => <code key={r}>{r} </code>)}</p>
    </section>
  );
}
