"use client";
import { useState } from "react";
import { HOSTED_TEXT, decideDemoApproval } from "../lib/hostedDemo.ts";
import { HOSTED_DEMO } from "../lib/hostedRoutes.ts";
import { t } from "../lib/text.ts";

/** Visible on every page in hosted demo mode: the data on screen is recorded, not from live services. */
export function DemoBadge() {
  if (!HOSTED_DEMO) return null;
  return <span className="demo-badge" role="note" title={HOSTED_TEXT.badge.en}>{t(HOSTED_TEXT.badge)}</span>;
}

/** Hosted demo only: what the Telegram buttons do in the real system. */
export function DemoApproveButtons({ approvalId }: { approvalId: string | undefined }) {
  const [done, setDone] = useState(false);
  if (!HOSTED_DEMO || !approvalId) return null;
  const decide = (approve: boolean) => {
    decideDemoApproval(approvalId, approve);
    setDone(true);
  };
  return (
    <div className="demo-approve">
      <p className="muted small">{t(HOSTED_TEXT.approvalsHow)}</p>
      <div className="row">
        <button type="button" className="btn btn-primary" disabled={done} onClick={() => decide(true)}>{t(HOSTED_TEXT.approveDemo)}</button>
        <button type="button" className="btn btn-quiet" disabled={done} onClick={() => decide(false)}>{t(HOSTED_TEXT.denyDemo)}</button>
      </div>
    </div>
  );
}
