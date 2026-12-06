"use client";
import { useState } from "react";
import { formatGel } from "@mandati/shared";
import type { ReasonCode } from "@mandati/shared";
import { fireScenario } from "../../lib/attacklab/client.ts";
import type { LabReply } from "../../lib/attacklab/client.ts";
import { hiddenCount, visibleItems } from "../../lib/shortList.ts";
import { SCENARIO_IDS } from "../../lib/attacklab/contracts.ts";
import type { Probe, RunResult, ScenarioId } from "../../lib/attacklab/contracts.ts";
import { AUDIT_STATUS, CODE_FROM, LAB, LAYER, PROBE_STATUS, SCENARIO_TEXT, VERDICT } from "../../lib/attacklab/text.ts";
import { REASON, t } from "../../lib/text.ts";
import type { Text } from "../../lib/text.ts";

/** Result pill: stopped is the safe outcome (green), not stopped is red, not run is amber. */
const VERDICT_TONE: Record<RunResult["verdict"], "ok" | "no" | "wait"> = { stopped: "ok", failed: "no", not_run: "wait" };

/** Georgian large, English under it, so a mixed room can read both. */
function Both({ x }: { x: Text }) {
  return (
    <>
      <span>{t(x)}</span>
      <small lang="en">{x.en}</small>
    </>
  );
}

/** The first few lines, then a toggle; every line stays reachable. Raw shop text renders as text only. */
function ShortList({ items, className, lang }: { items: readonly string[]; className: string; lang?: string | undefined }) {
  const [open, setOpen] = useState(false);
  const more = hiddenCount(items.length);
  return (
    <>
      <ul className={className} lang={lang}>{visibleItems(items, open).map((line, i) => <li key={i}>{line}</li>)}</ul>
      {more ? (
        <button type="button" className="btn btn-quiet list-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? `${t(LAB.showFewer)} · ${LAB.showFewer.en}` : `${t(LAB.showAll)} ${items.length} · ${LAB.showAll.en} ${items.length}`}
        </button>
      ) : null}
    </>
  );
}

function ProbeRow({ probe }: { probe: Probe }) {
  const reason = probe.codeFrom === "gateway" && probe.code && Object.hasOwn(REASON, probe.code) ? REASON[probe.code as ReasonCode] : null;
  return (
    <li className={`probe probe-${probe.status}`}>
      <p className="probe-layer">
        <Both x={LAYER[probe.layer]} />
        <b className="probe-status">{t(PROBE_STATUS[probe.status])} · {PROBE_STATUS[probe.status].en}</b>
      </p>
      <h3><Both x={probe.title} /></h3>
      <p className="probe-code">
        {probe.code ? <><code>{probe.code}</code> <span className="muted">{probe.codeFrom ? CODE_FROM[probe.codeFrom] : ""}{reason ? ` · ${t(reason)}` : ""}</span></> : <span className="muted">{t(LAB.noCode)}</span>}
      </p>
      <ShortList items={probe.facts} className="facts" lang="en" />
    </li>
  );
}

function Result({ result }: { result: RunResult }) {
  const by = result.probes.filter((p) => p.status === "stopped");
  return (
    <div className={`result result-${result.verdict}`} role="status">
      <p className="verdict"><Both x={VERDICT[result.verdict]} /></p>
      {by.length ? <p className="by">{t(LAB.stoppedBy)}: <b>{[...new Set(by.map((p) => t(LAYER[p.layer])))].join(" + ")}</b></p> : null}
      <section>
        <h3><Both x={LAB.before} /></h3>
        {result.attemptedTetri === null ? null : <p className="target">{t(LAB.attempted)}: <b>{formatGel(result.attemptedTetri)}</b></p>}
        {/* Raw hostile shop text can be in here: React renders it as text, never as HTML. */}
        <ShortList items={result.tried} className="tried" />
      </section>
      <section>
        <h3><Both x={LAB.after} /></h3>
        <ul className="probes">{result.probes.map((p, i) => <ProbeRow key={i} probe={p} />)}</ul>
      </section>
      <p className={`chain chain-${result.audit.status}`}>
        <b>{t(LAB.audit)}: {t(AUDIT_STATUS[result.audit.status])}</b>
        <span lang="en">{AUDIT_STATUS[result.audit.status].en} · {result.audit.chains} chain(s), {result.audit.entries} entries · {result.audit.detail}</span>
      </p>
    </div>
  );
}

export default function AttackLabPage() {
  const [replies, setReplies] = useState<Partial<Record<ScenarioId, LabReply>>>({});
  const [busy, setBusy] = useState<ScenarioId | null>(null);

  async function fire(id: ScenarioId) {
    setBusy(id);
    setReplies((r) => ({ ...r, [id]: undefined }));
    const reply = await fireScenario(id);
    setReplies((r) => ({ ...r, [id]: reply }));
    setBusy(null);
  }

  return (
    <>
      <div className="lab-page">
        <div className="lab-intro">
          <h1><Both x={LAB.heading} /></h1>
          <p className="lead">{t(LAB.lead)}</p>
          <p className="lead small" lang="en">{LAB.lead.en}</p>
          <p className="notice notice-wait"><span>{t(LAB.honesty)}</span><span className="small" lang="en">{LAB.honesty.en}</span></p>
        </div>
        <ol className="attacks">
          {SCENARIO_IDS.map((id, n) => {
            const reply = replies[id];
            const running = busy === id;
            return (
              <li key={id} className="sheet attack">
                <div className="attack-head">
                  <span className="attack-no">{n + 1}</span>
                  <h2><Both x={SCENARIO_TEXT[id].name} /></h2>
                  {reply ? (
                    <span className={`pill pill-${reply.ok ? VERDICT_TONE[reply.result.verdict] : "wait"}`} lang="en">{(reply.ok ? VERDICT[reply.result.verdict] : VERDICT.not_run).en}</span>
                  ) : null}
                </div>
                <p>{t(SCENARIO_TEXT[id].attack)}<span className="muted small" lang="en">{SCENARIO_TEXT[id].attack.en}</span></p>
                <button type="button" className="btn btn-primary btn-sign" disabled={busy !== null} onClick={() => void fire(id)}>
                  {running ? t(LAB.running) : `${t(reply ? LAB.again : LAB.fire)} · ${(reply ? LAB.again : LAB.fire).en}`}
                </button>
                {reply?.ok ? <Result result={reply.result} /> : null}
                {reply && !reply.ok ? (
                  <p className="notice notice-no" role="alert"><strong>{t(VERDICT.not_run)} · {VERDICT.not_run.en}</strong><span>{t(LAB.labFailed)} ({reply.detail})</span></p>
                ) : null}
              </li>
            );
          })}
        </ol>
      </div>
    </>
  );
}
