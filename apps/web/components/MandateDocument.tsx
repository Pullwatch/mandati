"use client";
import Link from "next/link";
import { useState } from "react";
import { formatGel } from "@mandati/shared";
import { loadMandate } from "../lib/actions.ts";
import { FAMILY, readFamily } from "../lib/family.ts";
import { setSession } from "../lib/session.ts";
import type { Session } from "../lib/session.ts";
import { CATEGORY, RAIL, UI, formatWhen, t } from "../lib/text.ts";
import { usePoll } from "./hooks.ts";
import { RevokeButton } from "./Revoke.tsx";
import { SpendRuler } from "./Ruler.tsx";
import { Seal } from "./Seal.tsx";
import { Chip, Failure, Loading, PageHead } from "./ui.tsx";

export function MandateDocument({ session, fresh }: { session: Session; fresh: boolean }) {
  const m = session.signed.mandate;
  const view = usePoll(`mandate:${m.id}:${session.revokedAt}`, () => loadMandate(session), 4000);
  const [draw] = useState(fresh);
  const status = view.data?.status;
  const family = readFamily(m.note);
  const note = family ? family.note : m.note;

  const goShop = status === "active" ? <Link href="/shop" className="btn btn-primary">{t(UI.goShop)}</Link> : null;
  const pct = (part: number) => `${m.budgetTetri > 0 ? Math.round(Math.min(100, Math.max(0, (part / m.budgetTetri) * 100))) : 0}% ${t(UI.of)}`;

  return (
    <div className="page">
      <PageHead
        title={t(UI.navMandate)}
        sub={<>{m.allowedCategories.map((c) => t(CATEGORY[c])).join(", ")}. {t(UI.stepUp)}: {formatGel(m.stepUpAboveTetri)}.</>}
        action={goShop}
      />

      <ul className="stats">
        <li className="stat">
          <span className="stat-label">{t(UI.budget)}</span>
          <b className="stat-value">{formatGel(m.budgetTetri)}</b>
          <span className="pill">{t(UI.stepUp)}: {formatGel(m.stepUpAboveTetri)}</span>
        </li>
        <li className="stat">
          <span className="stat-label">{t(UI.spent)}</span>
          <b className="stat-value">{view.data ? formatGel(view.data.spentTetri) : "…"}</b>
          {view.data ? <span className="pill">{pct(view.data.spentTetri)}</span> : null}
        </li>
        <li className="stat">
          <span className="stat-label">{t(UI.held)}</span>
          <b className="stat-value">{view.data ? formatGel(view.data.heldTetri) : "…"}</b>
          {view.data ? <span className="pill">{pct(view.data.heldTetri)}</span> : null}
        </li>
        <li className="stat stat-key">
          <span className="stat-label">{t(UI.left)}</span>
          <b className="stat-value">{view.data ? formatGel(view.data.remainingBudgetTetri) : "…"}</b>
          {view.data ? <span className="pill">{pct(view.data.remainingBudgetTetri)}</span> : null}
        </li>
      </ul>

      <div className="split split-doc">
      <article className="sheet">
        <div className="sheet-head">
          <div>
            <p className="muted small">{t(UI.signedBy)}</p>
            <h2>{m.principal.displayName}</h2>
          </div>
          {status ? <Chip tone={status === "active" ? "ok" : "no"}>{t(status === "active" ? UI.active : status === "revoked" ? UI.revoked : UI.expired)}</Chip> : null}
        </div>

        {view.data ? (
          <SpendRuler budgetTetri={m.budgetTetri} spentTetri={view.data.spentTetri} heldTetri={view.data.heldTetri} leftTetri={view.data.remainingBudgetTetri} />
        ) : view.error ? null : <Loading />}
        <Failure error={view.error} onRetry={view.refresh} />

        <dl className="terms">
          <div><dt>{t(UI.validUntil)}</dt><dd>{formatWhen(m.expiresAt)}</dd></div>
          <div><dt>{t(UI.rails)}</dt><dd>{m.rails.map((r) => t(RAIL[r])).join(", ")}</dd></div>
          {family ? (
            <>
              <div><dt>{t(FAMILY.sumFrom)}</dt><dd>{family.sender}</dd></div>
              <div><dt>{t(FAMILY.sumTo)}</dt><dd>{family.recipient}, {m.deliveryCity === "Kutaisi" ? "ქუთაისი" : m.deliveryCity}</dd></div>
            </>
          ) : null}
          {note ? <div><dt>{t(UI.note)}</dt><dd>{note}</dd></div> : null}
          <div><dt>{t(UI.fingerprint)}</dt><dd className="hash" title={session.mandateHash}>{session.mandateHash.slice(0, 8)} {session.mandateHash.slice(8, 16)} … {session.mandateHash.slice(-8)}</dd></div>
        </dl>

        {status === "active" ? (
          <>
            <Link href={`/proof?mandate=${m.id}`} className="btn btn-quiet">{t(UI.seeProof)}</Link>
            <RevokeButton session={session} onDone={view.refresh} />
            <p className="muted small">{t(UI.newMandateWarn)}</p>
          </>
        ) : status ? (
          // Never offered while the status is unknown: that would drop a mandate that may still be live.
          <button type="button" className="btn btn-primary" onClick={() => setSession(null)}>{t(UI.newMandate)}</button>
        ) : null}
      </article>

      <aside className="seal-card">
        <Seal hash={session.mandateHash} state={status === "revoked" || status === "expired" ? "void" : "active"} label={t(UI.fingerprint)} draw={draw} />
        <p className="muted small" aria-hidden="true">{t(UI.fingerprint)}</p>
      </aside>
      </div>
    </div>
  );
}
