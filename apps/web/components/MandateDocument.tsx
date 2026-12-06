"use client";
import Link from "next/link";
import { useState } from "react";
import { formatGel } from "@mandati/shared";
import { loadMandate } from "../lib/actions.ts";
import { ServiceError } from "../lib/api.ts";
import { FAMILY, readFamily } from "../lib/family.ts";
import { setSession } from "../lib/session.ts";
import type { Session } from "../lib/session.ts";
import { CATEGORY, RAIL, UI, formatWhen, t } from "../lib/text.ts";
import { usePoll } from "./hooks.ts";
import { RevokeButton } from "./Revoke.tsx";
import { SpendRuler } from "./Ruler.tsx";
import { Seal } from "./Seal.tsx";
import { Chip, Failure, Loading } from "./ui.tsx";

export function MandateDocument({ session, fresh }: { session: Session; fresh: boolean }) {
  const m = session.signed.mandate;
  const view = usePoll(`mandate:${m.id}:${session.revokedAt}`, () => loadMandate(session), 4000);
  const [draw] = useState(fresh);
  const status = view.data?.status;
  const family = readFamily(m.note);
  const note = family ? family.note : m.note;

  return (
    <div className="split">
      <div className="intro">
        <h1>{formatGel(m.budgetTetri)}</h1>
        <p className="lead">{m.allowedCategories.map((c) => t(CATEGORY[c])).join(", ")}. {t(UI.stepUp)}: {formatGel(m.stepUpAboveTetri)}.</p>
        <Seal hash={session.mandateHash} state={status === "revoked" || status === "expired" ? "void" : "active"} label={t(UI.fingerprint)} draw={draw} />
      </div>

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
            <Link href="/shop" className="btn btn-primary">{t(UI.goShop)}</Link>
            <Link href={`/proof?mandate=${m.id}`} className="btn btn-quiet">{t(UI.seeProof)}</Link>
            <RevokeButton session={session} onDone={view.refresh} />
            <p className="muted small">{t(UI.newMandateWarn)}</p>
          </>
        ) : status || (view.error instanceof ServiceError && view.error.code === "MANDATE_NOT_FOUND") ? (
          // Never offered while the status is unknown: that would drop a mandate that may still be live.
          <button type="button" className="btn btn-primary" onClick={() => setSession(null)}>{t(UI.newMandate)}</button>
        ) : null}
      </article>
    </div>
  );
}
