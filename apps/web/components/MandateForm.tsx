"use client";
import { useState } from "react";
import type { FormEvent } from "react";
import { formatGel, gelToTetri, tetriToGel } from "@mandati/shared";
import type { Category, Rail } from "@mandati/shared";
import { signAndRegister } from "../lib/actions.ts";
import { FAMILY, PRESETS, RECIPIENTS } from "../lib/family.ts";
import { DEFAULT_DRAFT, draftProblems, parseGel } from "../lib/mandate.ts";
import type { MandateDraft } from "../lib/mandate.ts";
import { CATEGORY, PROBLEMS, RAIL, UI, t } from "../lib/text.ts";
import { LimitRuler } from "./Ruler.tsx";
import { Seal } from "./Seal.tsx";
import { Failure, Notice } from "./ui.tsx";

const CATEGORIES: Category[] = ["pharmacy", "grocery"];
const RAILS: Rail[] = ["tbc", "solana"];
const DAYS = [1, 3, 7, 14];
const dayLabel = (n: number) => `${n} ${t({ ka: "დღე", en: n === 1 ? "day" : "days" })}`;

const toggle = <T,>(list: T[], item: T, order: readonly T[]) =>
  order.filter((x) => (x === item ? !list.includes(item) : list.includes(x)));

/** Sliders work in integer tetri; the text field keeps what the person typed, in GEL. */
const gelText = (tetri: string) => tetriToGel(Number(tetri)).replace(/\.00$/, "");

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

export function MandateForm({ onSigned }: { onSigned: () => void }) {
  const [draft, setDraft] = useState<MandateDraft>(DEFAULT_DRAFT);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = (patch: Partial<MandateDraft>) => setDraft((d) => ({ ...d, ...patch }));

  const problems = draftProblems(draft);
  const noRecipient = !draft.recipient.trim();
  const budget = parseGel(draft.budgetGel) ?? 0;
  const stepUp = parseGel(draft.stepUpGel) ?? 0;
  const preset = PRESETS.find((p) => p.budgetGel === draft.budgetGel && p.stepUpGel === draft.stepUpGel && p.days === draft.days && sameSet(p.categories, draft.categories))?.id;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (problems.length || noRecipient) return;
    setBusy(true);
    setError(null);
    try {
      if (!(await ed25519Works())) throw new Error(t(UI.noEd25519));
      await signAndRegister(draft);
      onSigned();
    } catch (err) {
      setError(err);
    }
    setBusy(false);
  }

  return (
    <div className="split">
      <div className="intro">
        <h1>{t(UI.mandateHeading)}</h1>
        <p className="lead">{t(UI.mandateLead)}</p>
        <Seal hash={null} state="blank" label={t(UI.fingerprint)} />
      </div>

      <form className="sheet" onSubmit={submit} noValidate>
        <section className="onboard" aria-labelledby="who-pays">
          <h2 id="who-pays"><i aria-hidden="true">1</i>{t(FAMILY.step1)}</h2>
          <div className="amounts">
            <label className="field">
              <span>{t(UI.name)}</span>
              <input value={draft.displayName} onChange={(e) => set({ displayName: e.target.value })} autoComplete="given-name" maxLength={60} />
            </label>
            <label className="field">
              <span>{t(FAMILY.place)}</span>
              <input value={draft.payerPlace} onChange={(e) => set({ payerPlace: e.target.value })} maxLength={60} />
            </label>
          </div>
        </section>

        <section className="onboard" aria-labelledby="who-receives">
          <h2 id="who-receives"><i aria-hidden="true">2</i>{t(FAMILY.step2)}</h2>
          <label className="field">
            <span>{t(FAMILY.recipient)}</span>
            <input value={draft.recipient} placeholder={t(FAMILY.recipientHint)} onChange={(e) => set({ recipient: e.target.value })} maxLength={60} />
          </label>
          <div className="choices">
            {RECIPIENTS.map((r) => (
              <button key={r} type="button" className="pick" aria-pressed={draft.recipient === r} onClick={() => set({ recipient: r })}>{r}</button>
            ))}
          </div>
          <p className="muted small">{t(FAMILY.city)}</p>
        </section>

        <section className="onboard" aria-labelledby="what-for">
          <h2 id="what-for"><i aria-hidden="true">3</i>{t(FAMILY.step3)}</h2>
          <fieldset>
            <legend>{t(FAMILY.presets)}</legend>
            <div className="presets">
              {PRESETS.map((p) => (
                <button key={p.id} type="button" className="preset" aria-pressed={preset === p.id}
                  onClick={() => set({ budgetGel: p.budgetGel, stepUpGel: p.stepUpGel, categories: p.categories, days: p.days })}>
                  <b>{t(p.name)}</b>
                  <span>{t(p.hint)}</span>
                  <span>{formatGel(gelToTetri(p.budgetGel))} · {dayLabel(p.days)}</span>
                </button>
              ))}
            </div>
          </fieldset>
          <div className="amounts">
            <label className="field amount">
              <span>{t(UI.budget)}</span>
              <span className="money">
                <input inputMode="decimal" value={draft.budgetGel} onChange={(e) => set({ budgetGel: e.target.value })} />
                <i aria-hidden="true">₾</i>
              </span>
              <input type="range" min={5000} max={100000} step={1000} value={budget} aria-label={t(UI.budget)} aria-valuetext={formatGel(budget)} onChange={(e) => set({ budgetGel: gelText(e.target.value) })} />
            </label>
            <label className="field amount">
              <span>{t(UI.stepUp)}</span>
              <span className="money">
                <input inputMode="decimal" value={draft.stepUpGel} onChange={(e) => set({ stepUpGel: e.target.value })} />
                <i aria-hidden="true">₾</i>
              </span>
              <input type="range" min={0} max={Math.max(500, budget)} step={500} value={stepUp} aria-label={t(UI.stepUp)} aria-valuetext={formatGel(stepUp)} onChange={(e) => set({ stepUpGel: gelText(e.target.value) })} />
            </label>
          </div>
          <LimitRuler budgetTetri={budget} stepUpTetri={stepUp} />

          <fieldset>
            <legend>{t(UI.categories)}</legend>
            <div className="choices">
              {CATEGORIES.map((c) => (
                <label key={c} className="choice">
                  <input type="checkbox" checked={draft.categories.includes(c)} onChange={() => set({ categories: toggle(draft.categories, c, CATEGORIES) })} />
                  <span>{t(CATEGORY[c])}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend>{t(UI.expiry)}</legend>
            <div className="choices segmented">
              {DAYS.map((n) => (
                <label key={n} className="choice">
                  <input type="radio" name="days" checked={draft.days === n} onChange={() => set({ days: n })} />
                  <span>{dayLabel(n)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        </section>

        <section className="onboard" aria-labelledby="how-pay">
          <h2 id="how-pay"><i aria-hidden="true">4</i>{t(FAMILY.step4)}</h2>
          <fieldset>
            <legend>{t(UI.rails)}</legend>
            <div className="choices">
              {RAILS.map((r) => (
                <label key={r} className="choice">
                  <input type="checkbox" checked={draft.rails.includes(r)} onChange={() => set({ rails: toggle(draft.rails, r, RAILS) })} />
                  <span>{t(RAIL[r])}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="field">
            <span>{t(UI.note)}</span>
            <input value={draft.note} placeholder={t(UI.notePlaceholder)} maxLength={300} onChange={(e) => set({ note: e.target.value })} />
          </label>
        </section>

        <section className="summary" aria-labelledby="summary-title">
          <h2 id="summary-title">{t(FAMILY.summary)}</h2>
          <dl className="terms">
            <div><dt>{t(FAMILY.sumFrom)}</dt><dd>{[draft.displayName, draft.payerPlace].map((s) => s.trim()).filter(Boolean).join(", ") || "—"}</dd></div>
            <div><dt>{t(FAMILY.sumTo)}</dt><dd>{draft.recipient.trim() || "—"}</dd></div>
            <div><dt>{t(FAMILY.sumBuys)}</dt><dd>{draft.categories.map((c) => t(CATEGORY[c])).join(", ") || "—"}</dd></div>
            <div><dt>{t(FAMILY.sumLimit)}</dt><dd>{formatGel(budget)}</dd></div>
            <div><dt>{t(FAMILY.sumAsk)}</dt><dd>{formatGel(stepUp)}</dd></div>
            <div><dt>{t(FAMILY.sumFor)}</dt><dd>{dayLabel(draft.days)}</dd></div>
          </dl>
        </section>

        {tried && (problems.length || noRecipient) ? (
          <Notice tone="no">{[...problems.map((p) => t(PROBLEMS[p])), ...(noRecipient ? [t(FAMILY.noRecipient)] : [])].join(" ")}</Notice>
        ) : null}
        <Failure error={error} />

        <button type="submit" className="btn btn-primary btn-sign" disabled={busy}>{busy ? t(UI.signing) : t(UI.sign)}</button>
        <p className="muted small">{t(UI.signHint)}</p>
      </form>
    </div>
  );
}

async function ed25519Works(): Promise<boolean> {
  try {
    await globalThis.crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
    return true;
  } catch {
    return false;
  }
}
