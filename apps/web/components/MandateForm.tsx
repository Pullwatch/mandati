"use client";
import { useState } from "react";
import type { FormEvent } from "react";
import type { Category, Rail } from "@mandati/shared";
import { signAndRegister } from "../lib/actions.ts";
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

export function MandateForm({ onSigned }: { onSigned: () => void }) {
  const [draft, setDraft] = useState<MandateDraft>(DEFAULT_DRAFT);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = (patch: Partial<MandateDraft>) => setDraft((d) => ({ ...d, ...patch }));

  const problems = draftProblems(draft);
  const budget = parseGel(draft.budgetGel) ?? 0;
  const stepUp = parseGel(draft.stepUpGel) ?? 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (problems.length) return;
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
        <label className="field">
          <span>{t(UI.name)}</span>
          <input value={draft.displayName} onChange={(e) => set({ displayName: e.target.value })} autoComplete="given-name" maxLength={60} />
        </label>

        <div className="amounts">
          <label className="field amount">
            <span>{t(UI.budget)}</span>
            <span className="money">
              <input inputMode="decimal" value={draft.budgetGel} onChange={(e) => set({ budgetGel: e.target.value })} />
              <i aria-hidden="true">₾</i>
            </span>
            <input type="range" min={50} max={1000} step={10} value={budget / 100} aria-label={t(UI.budget)} onChange={(e) => set({ budgetGel: e.target.value })} />
          </label>
          <label className="field amount">
            <span>{t(UI.stepUp)}</span>
            <span className="money">
              <input inputMode="decimal" value={draft.stepUpGel} onChange={(e) => set({ stepUpGel: e.target.value })} />
              <i aria-hidden="true">₾</i>
            </span>
            <input type="range" min={0} max={Math.max(5, budget / 100)} step={5} value={stepUp / 100} aria-label={t(UI.stepUp)} onChange={(e) => set({ stepUpGel: e.target.value })} />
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
          <input value={draft.note} placeholder={t(UI.notePlaceholder)} maxLength={500} onChange={(e) => set({ note: e.target.value })} />
        </label>

        {tried && problems.length ? (
          <Notice tone="no">{problems.map((p) => t(PROBLEMS[p])).join(" ")}</Notice>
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
