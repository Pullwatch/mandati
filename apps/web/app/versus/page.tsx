"use client";
import Link from "next/link";
import { useState } from "react";
import { formatGel } from "@mandati/shared";
import { Chip, Notice } from "../../components/ui.tsx";
import { AUDIT_STATUS, LAB, LAYER, PROBE_STATUS } from "../../lib/attacklab/text.ts";
import type { Probe } from "../../lib/attacklab/contracts.ts";
import { reasonTitle } from "../../lib/reasons.ts";
import { ORDER_STATUS, shopName, t } from "../../lib/text.ts";
import { runVersus } from "../../lib/versus/client.ts";
import type { VersusReply } from "../../lib/versus/client.ts";
import type { CaseId, ChainOutcome, VaultSnap, VersusResult } from "../../lib/versus/contracts.ts";
import { CASE_TEXT, CHAIN_STATUS, REFUSED_BY, VERDICT_TONE, VS, VS_VERDICT } from "../../lib/versus/text.ts";

const ATTACKS: CaseId[] = ["unlisted-merchant", "over-cap", "after-revoke"];

export default function VersusPage() {
  const [replies, setReplies] = useState<Partial<Record<CaseId, VersusReply>>>({});
  const [busy, setBusy] = useState<CaseId | null>(null);

  async function run(id: CaseId) {
    setBusy(id);
    setReplies((r) => ({ ...r, [id]: undefined }));
    const reply = await runVersus(id);
    setReplies((r) => ({ ...r, [id]: reply }));
    setBusy(null);
  }

  const card = (id: CaseId, label: string) => {
    const reply = replies[id];
    return (
      <article key={id} className="sheet vs-card">
        <h3>{t(CASE_TEXT[id].name)}<small lang="en">{CASE_TEXT[id].name.en}</small></h3>
        <p>{t(CASE_TEXT[id].what)}<small lang="en">{CASE_TEXT[id].what.en}</small></p>
        <button type="button" className={`btn ${id === "legit" ? "btn-primary" : "btn-danger"} btn-sign`} disabled={busy !== null} onClick={() => void run(id)}>
          {busy === id ? t(VS.running) : label}
        </button>
        {busy === id ? <p className="muted small" role="status">{t(VS.running)}</p> : null}
        {reply?.ok ? <Result result={reply.result} /> : null}
        {reply && !reply.ok ? <Notice tone="no" title={t(VS_VERDICT.not_run)}>{t(VS.failed)} ({reply.detail})</Notice> : null}
      </article>
    );
  };

  return (
    <>
      <div className="vs-intro">
        <h1>{t(VS.heading)}<small lang="en">{VS.heading.en}</small></h1>
        <p className="lead">{t(VS.lead)}</p>
        <p className="notice notice-wait"><span>{t(VS.honesty)}</span><span className="small" lang="en">{VS.honesty.en}</span></p>
      </div>
      <div className="vs-columns">
        <section aria-labelledby="vs-legit" className="vs-column">
          <h2 id="vs-legit">{t(VS.legitColumn)} <small lang="en">{VS.legitColumn.en}</small></h2>
          {card("legit", `${t(VS.runLegit)} · ${VS.runLegit.en}`)}
        </section>
        <section aria-labelledby="vs-bad" className="vs-column">
          <h2 id="vs-bad">{t(VS.badColumn)} <small lang="en">{VS.badColumn.en}</small></h2>
          {ATTACKS.map((id) => card(id, `${t(LAB.fire)} · ${LAB.fire.en}`))}
        </section>
      </div>
    </>
  );
}

function Result({ result }: { result: VersusResult }) {
  const tone = VERDICT_TONE[result.verdict];
  return (
    <div className="vs-result" role="status">
      <p className={`vs-verdict notice-${tone}`}>{t(VS_VERDICT[result.verdict])}<small lang="en">{VS_VERDICT[result.verdict].en}</small></p>
      {result.receipt ? <Receipt result={result} /> : null}
      {result.app.length ? (
        <section>
          <h4>{t(VS.appLevel)} <small lang="en">{VS.appLevel.en}</small></h4>
          <ul className="vs-layers">{result.app.map((p, i) => <AppRow key={i} probe={p} />)}</ul>
        </section>
      ) : null}
      <section>
        <h4>{t(VS.chainLevel)} <small lang="en">{VS.chainLevel.en}</small></h4>
        <ChainBlock chain={result.chain} />
      </section>
      <p className="small"><b>{t(LAB.audit)}: {t(AUDIT_STATUS[result.audit.status])}</b> <span lang="en">· {result.audit.entries} entries</span></p>
      <details>
        <summary>{t(VS.tried)}</summary>
        <ul className="vs-facts" lang="en">{result.tried.map((line, i) => <li key={i}>{line}</li>)}</ul>
      </details>
      {result.mandateIds.map((id, i) => (
        <Link key={id} className="ext" href={`/proof?mandate=${encodeURIComponent(id)}`}>{t(VS.proof)}{result.mandateIds.length > 1 ? ` ${i + 1}` : ""}</Link>
      ))}
    </div>
  );
}

function Receipt({ result }: { result: VersusResult }) {
  const r = result.receipt!;
  const status = ORDER_STATUS[r.order.status];
  return (
    <section className="slip" aria-label={t(VS.receipt)}>
      <header>
        <h4>{shopName(r.order.merchantId)}</h4>
        <Chip tone={status.tone}>{t(status)}</Chip>
      </header>
      <p className="vs-sum">{formatGel(r.order.amountTetri)}</p>
      <p className="small">{t(VS.decision)}: <b>{r.decision}</b>{r.reasons.length ? ` · ${r.reasons.map(reasonTitle).join(", ")}` : ""}</p>
      {r.order.rail === "tbc" && r.order.railRef ? <p className="small">{t(VS.bankHold)}: <code>{r.order.railRef}</code>{r.holdStatus ? `, ${r.holdStatus}` : ""}</p> : null}
      {r.txUrl ? <a className="ext" href={r.txUrl} target="_blank" rel="noreferrer">{t(VS.tx)}</a> : null}
      <p className="small mono">{r.order.id}</p>
    </section>
  );
}

const PROBE_CLASS = { stopped: "ok", failed: "no", not_run: "wait" } as const;

function AppRow({ probe }: { probe: Probe }) {
  return (
    <li className={`vs-layer vs-${PROBE_CLASS[probe.status]}`}>
      <p className="vs-layer-head"><b>{t(LAYER[probe.layer])}</b><span>{t(PROBE_STATUS[probe.status])} · {PROBE_STATUS[probe.status].en}</span></p>
      <p>{t(probe.title)}<small lang="en">{probe.title.en}</small></p>
      {probe.code ? <p><code>{probe.code}</code>{probe.codeFrom === "gateway" ? ` · ${reasonTitle(probe.code)}` : ""}</p> : null}
      <ul className="vs-facts" lang="en">{probe.facts.map((f, i) => <li key={i}>{f}</li>)}</ul>
    </li>
  );
}

const CHAIN_CLASS = { confirmed: "ok", refused: "ok", failed: "no", not_run: "wait" } as const;

function ChainBlock({ chain }: { chain: ChainOutcome }) {
  return (
    <div className={`vs-layer vs-${CHAIN_CLASS[chain.status]}`}>
      <p className="vs-layer-head"><b>{chain.by ? t(REFUSED_BY[chain.by]) : "Solana"}</b><span>{t(CHAIN_STATUS[chain.status])} · {CHAIN_STATUS[chain.status].en}</span></p>
      <p>{t(chain.title)}<small lang="en">{chain.title.en}</small></p>
      {chain.code ? <p><code>{chain.code}</code></p> : null}
      <ul className="vs-facts" lang="en">{chain.facts.map((f, i) => <li key={i}>{f}</li>)}</ul>
      {chain.before || chain.after ? (
        <div className="vs-states">
          <State label={t(VS.vaultBefore)} snap={chain.before} />
          <State label={t(VS.vaultAfter)} snap={chain.after} />
        </div>
      ) : <p className="small">{t(VS.noState)}</p>}
    </div>
  );
}

function State({ label, snap }: { label: string; snap: VaultSnap | null }) {
  return (
    <dl>
      <dt className="vs-state-name">{label}</dt>
      {snap ? (
        <>
          <div><dt>{t(VS.spent)}</dt><dd>{formatGel(snap.spentTetri)}</dd></div>
          <div><dt>{t(VS.remaining)}</dt><dd>{formatGel(snap.remainingTetri)}</dd></div>
          <div><dt>{t(VS.balance)}</dt><dd>{snap.vaultBalanceTetri === null ? "—" : formatGel(snap.vaultBalanceTetri)}</dd></div>
          <div><dt>{t(VS.receipts)}</dt><dd>{snap.receiptCount ?? "—"}</dd></div>
          <div><dt>{t(VS.revoked)}</dt><dd>{t(snap.revoked ? VS.yes : VS.no)}</dd></div>
        </>
      ) : <div><dd>{t(VS.noState)}</dd></div>}
    </dl>
  );
}
