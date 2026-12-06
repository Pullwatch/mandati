"use client";
import { useState } from "react";
import type { FormEvent } from "react";
import { formatGel, gelToTetri } from "@mandati/shared";
import type { Category, Rail } from "@mandati/shared";
import { signAndRegister } from "../lib/actions.ts";
import { BUDGET_CHIPS_GEL, BUDGET_SLIDER, STEP_UP_CHIPS_GEL, STEP_UP_SLIDER_STEP, chipOn, dayText, gelText, limitLine, pickBudget, sliderValue, stepUpChipAllowed, stepUpSliderMax } from "../lib/amount.ts";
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
const dayLabel = (n: number) => t(dayText(n));

const toggle = <T,>(list: T[], item: T, order: readonly T[]) =>
  order.filter((x) => (x === item ? !list.includes(item) : list.includes(x)));

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

export function MandateForm({ onSigned }: { onSigned: () => void }) {
  const [draft, setDraft] = useState<MandateDraft>(DEFAULT_DRAFT);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = (patch: Partial<MandateDraft>) => setDraft((d) => ({ ...d, ...patch }));
  /** Chips and the slider set the budget in tetri and pull the threshold down with it; typing does not. */
  const setBudget = (tetri: number) => setDraft((d) => ({ ...d, ...pickBudget(d, tetri) }));

  const problems = draftProblems(draft);
  const noRecipient = !draft.recipient.trim();
  const budget = parseGel(draft.budgetGel) ?? 0;
  const stepUp = parseGel(draft.stepUpGel) ?? 0;
  const over = problems.includes("stepUpOverBudget");
  const stepUpMax = stepUpSliderMax(budget);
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
        <section className="onboard how-much" aria-labelledby="how-much">
          <h2 id="how-much"><i aria-hidden="true">1</i>{t(FAMILY.stepAmount)}</h2>

          <div className="amount-block">
            <label className="amount-label" htmlFor="budget">{t(FAMILY.budgetBig)}</label>
            <span className="money money-lg">
              <input id="budget" inputMode="decimal" autoComplete="off" enterKeyHint="next" value={draft.budgetGel}
                aria-invalid={tried && problems.includes("budget")} onChange={(e) => set({ budgetGel: e.target.value })} />
              <i aria-hidden="true">₾</i>
            </span>
            <div className="chips" role="group" aria-label={t(FAMILY.budgetChips)}>
              {BUDGET_CHIPS_GEL.map((g) => (
                <button key={g} type="button" className="pick" aria-pressed={chipOn(draft.budgetGel, g)} onClick={() => setBudget(g * 100)}>{g} ₾</button>
              ))}
            </div>
            <input type="range" min={BUDGET_SLIDER.min} max={BUDGET_SLIDER.max} step={BUDGET_SLIDER.step}
              value={sliderValue(budget, BUDGET_SLIDER.min, BUDGET_SLIDER.max)} aria-label={t(FAMILY.budgetBig)} aria-valuetext={formatGel(budget)}
              onChange={(e) => setBudget(Number(e.target.value))} />
          </div>

          <div className="amount-block">
            <label className="amount-label" htmlFor="step-up">{t(FAMILY.askAbove)}</label>
            <span className="money money-md">
              <input id="step-up" inputMode="decimal" autoComplete="off" value={draft.stepUpGel} aria-describedby="step-up-hint"
                aria-invalid={over || (tried && problems.includes("stepUp"))} onChange={(e) => set({ stepUpGel: e.target.value })} />
              <i aria-hidden="true">₾</i>
            </span>
            <div className="chips" role="group" aria-label={t(FAMILY.askChips)}>
              {STEP_UP_CHIPS_GEL.map((g) => (
                <button key={g} type="button" className="pick" aria-pressed={chipOn(draft.stepUpGel, g)} disabled={!stepUpChipAllowed(draft.budgetGel, g)}
                  onClick={() => set({ stepUpGel: String(g) })}>{g} ₾</button>
              ))}
            </div>
            <input type="range" min={0} max={stepUpMax} step={STEP_UP_SLIDER_STEP} value={sliderValue(stepUp, 0, stepUpMax)}
              aria-label={t(FAMILY.askAbove)} aria-valuetext={formatGel(stepUp)} onChange={(e) => set({ stepUpGel: gelText(Number(e.target.value)) })} />
            <p id="step-up-hint" className={over ? "hint hint-no" : "hint"}>{over ? t(PROBLEMS.stepUpOverBudget) : t(FAMILY.askHint)}</p>
          </div>

          <LimitRuler budgetTetri={budget} stepUpTetri={stepUp} />

          <fieldset className="templates">
            <legend>{t(FAMILY.templates)}</legend>
            <div className="presets">
              {PRESETS.map((p) => (
                <button key={p.id} type="button" className="preset" aria-pressed={preset === p.id}
                  onClick={() => set({ budgetGel: p.budgetGel, stepUpGel: p.stepUpGel, categories: p.categories, days: p.days })}>
                  <b>{t(p.name)}</b>
                  <span>{formatGel(gelToTetri(p.budgetGel))} · {dayLabel(p.days)}</span>
                </button>
              ))}
            </div>
          </fieldset>
        </section>

        <section className="onboard" aria-labelledby="what-for">
          <h2 id="what-for"><i aria-hidden="true">2</i>{t(FAMILY.step3)}</h2>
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

        <section className="onboard" aria-labelledby="who-pays">
          <h2 id="who-pays"><i aria-hidden="true">3</i>{t(FAMILY.step1)}</h2>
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
          <h2 id="who-receives"><i aria-hidden="true">4</i>{t(FAMILY.step2)}</h2>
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

        <section className="onboard" aria-labelledby="how-pay">
          <h2 id="how-pay"><i aria-hidden="true">5</i>{t(FAMILY.step4)}</h2>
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

        <p className="limit-line"><b>{t(FAMILY.liveSummary)}:</b> {t(limitLine(budget, stepUp, draft.days, draft.categories))}</p>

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
