"use client";
// Attack lab: fires the existing lab and compare runs against the running services, one at a time, and
// shows the outcome per scenario. "tried" lines can quote raw hostile shop text: rendered as text only.
import { useState } from "react";
import { LAB_ITEMS, OUTCOME_TONE, runLabItem } from "./attackLab.ts";
import { HOSTED_TEXT } from "../../../lib/hostedDemo.ts";
import { HOSTED_DEMO } from "../../../lib/hostedRoutes.ts";
import type { LabItem, LabReply } from "./attackLab.ts";
import { BackBar } from "./states.tsx";

export function AttackLabScreen({ onBack, run = runLabItem }: { onBack: () => void; run?: (item: LabItem) => Promise<LabReply> }) {
  const [replies, setReplies] = useState<Record<string, LabReply>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const fire = async (item: LabItem) => {
    setBusy(item.key);
    setReplies(({ [item.key]: _old, ...rest }) => rest);
    const reply = await run(item);
    setReplies((r) => ({ ...r, [item.key]: reply }));
    setOpen(item.key);
    setBusy(null);
  };

  const groups: { title: string; items: LabItem[] }[] = [
    { title: "Legit vs unauthorized", items: LAB_ITEMS.filter((i) => i.kind === "versus") },
    { title: "Attacks", items: LAB_ITEMS.filter((i) => i.kind === "attack") },
  ];

  return (
    <section className="ph-page" aria-labelledby="ph-lab-title">
      <BackBar onBack={onBack} />
      <header className="ph-page-head ph-page-head-tight">
        <div>
          <p className="ph-brand">Demo Bank <span className="ph-concept">Concept demo</span></p>
          <h1 id="ph-lab-title" className="ph-title">Attack lab</h1>
        </div>
      </header>
      {HOSTED_DEMO ? (
        <p className="ph-intro ph-title-pad"><span className="ph-src ph-src-demo">{HOSTED_TEXT.badge.en}</span> These are recorded results of the attack runs. Nothing is fired live here; run the local stack to fire them for real.</p>
      ) : (
      <p className="ph-intro ph-title-pad">
        Each run goes against the running services with its own test mandate (public DEV key). Bank and shops are MOCK, Solana is devnet. Your mandate is not touched.
      </p>
      )}
      {groups.map((g) => (
        <div key={g.title}>
          <h2 className="ph-group">{g.title}</h2>
          <ul className="ph-pay-list" aria-label={g.title}>
            {g.items.map((item) => {
              const reply = replies[item.key];
              const running = busy === item.key;
              const outcome = reply?.ok ? reply.result.outcome : reply ? "NOT RUN" : null;
              return (
                <li key={item.key} className="ph-pay ph-lab">
                  <span className="ph-pay-main">
                    <span className="ph-pay-merchant">{item.name}</span>
                    {outcome ? <span className={`ph-state-chip ph-tone-${OUTCOME_TONE[outcome]}`} role="status">{outcome}</span> : null}
                  </span>
                  <span className="ph-lab-what">{item.what}</span>
                  <span className="ph-lab-actions">
                    <button type="button" className="ph-btn" aria-label={`${reply ? "Run again" : "Run"}: ${item.name}`} disabled={busy !== null} onClick={() => void fire(item)}>
                      {running ? "Running…" : reply ? "Run again" : "Run"}
                    </button>
                    {reply?.ok ? (
                      <button type="button" className="ph-link-btn" aria-expanded={open === item.key} aria-label={`Evidence: ${item.name}`} onClick={() => setOpen(open === item.key ? null : item.key)}>
                        {open === item.key ? "Hide evidence" : "Evidence"}
                      </button>
                    ) : null}
                  </span>
                  {reply && !reply.ok ? <p className="ph-field-error" role="alert">Not run: {reply.detail}</p> : null}
                  {reply?.ok && open === item.key ? (
                    <div className="ph-lab-evidence">
                      <p className="ph-lab-h">Tried</p>
                      <ul className="ph-sheet-list">{reply.result.tried.map((t, i) => <li key={i}>{t}</li>)}</ul>
                      <p className="ph-lab-h">What happened</p>
                      <ul className="ph-sheet-list">
                        {reply.result.evidence.map((e, i) => (
                          <li key={i}>
                            <b>{e.layer}</b>: {e.status}{e.code ? ` (${e.code})` : ""}
                            {e.facts.length ? <span className="ph-lab-facts">{e.facts.join(" · ")}</span> : null}
                          </li>
                        ))}
                      </ul>
                      <p className="ph-lab-audit">{reply.result.audit}</p>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );
}
