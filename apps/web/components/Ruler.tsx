"use client";
import { formatGel } from "@mandati/shared";
import { UI, t } from "../lib/text.ts";

const pct = (part: number, whole: number) => `${whole > 0 ? Math.min(100, Math.max(0, (part / whole) * 100)) : 0}%`;

/** The budget as a ruler: up to the notch the agent pays by itself, above it the person is asked. */
export function LimitRuler({ budgetTetri, stepUpTetri }: { budgetTetri: number; stepUpTetri: number }) {
  const notch = Math.min(stepUpTetri, budgetTetri);
  return (
    <div className="ruler">
      <div className="ruler-bar" aria-hidden="true">
        <span className="seg seg-ok" style={{ width: pct(notch, budgetTetri) }} />
        <span className="seg seg-wait" style={{ width: pct(budgetTetri - notch, budgetTetri) }} />
        <span className="notch" style={{ left: pct(notch, budgetTetri) }} />
      </div>
      <dl className="legend">
        <div className="key-ok">
          <dt>{t(UI.rulerAuto)}</dt>
          <dd>0 – {formatGel(notch)}</dd>
        </div>
        <div className="key-wait">
          <dt>{t(UI.rulerAsk)}</dt>
          <dd>{formatGel(notch)} – {formatGel(budgetTetri)}</dd>
        </div>
      </dl>
    </div>
  );
}

/** The same ruler after signing: what is paid, what is on hold, what is left. */
export function SpendRuler({ budgetTetri, spentTetri, heldTetri, leftTetri }: { budgetTetri: number; spentTetri: number; heldTetri: number; leftTetri: number }) {
  return (
    <div className="ruler">
      <div className="ruler-bar" aria-hidden="true">
        <span className="seg seg-spent" style={{ width: pct(spentTetri, budgetTetri) }} />
        <span className="seg seg-wait" style={{ width: pct(heldTetri, budgetTetri) }} />
        <span className="seg seg-ok" style={{ width: pct(leftTetri, budgetTetri) }} />
      </div>
      <dl className="legend">
        <div className="key-spent"><dt>{t(UI.spent)}</dt><dd>{formatGel(spentTetri)}</dd></div>
        <div className="key-wait"><dt>{t(UI.held)}</dt><dd>{formatGel(heldTetri)}</dd></div>
        <div className="key-ok"><dt>{t(UI.left)}</dt><dd>{formatGel(leftTetri)}</dd></div>
      </dl>
    </div>
  );
}
