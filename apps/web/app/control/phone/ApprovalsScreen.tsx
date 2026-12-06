"use client";
// Approvals tab: live list (polled), decided in Telegram. Cards can be swiped away (hidden on this phone only).
import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { HOSTED_TEXT, decideDemoApproval } from "../../../lib/hostedDemo.ts";
import { HOSTED_DEMO } from "../../../lib/hostedRoutes.ts";
import type { ApprovalItem } from "./approvals.ts";
import { newlyDecided } from "./approvals.ts";
import { GlyphIcon } from "./icons.tsx";
import { EmptyBlock, ErrorBlock, LoadingBlock } from "./states.tsx";
import { axisOf, swipeOutcome } from "./swipe.ts";
import type { Polled } from "./usePoll.ts";

const HIDDEN_KEY = "demobank.phone.hiddenApprovals.v1";

function readHidden(): string[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(HIDDEN_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function time(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

export function ApprovalsScreen({ polled, onRefresh }: { polled: Polled<ApprovalItem[]> | null; onRefresh: () => void }) {
  const [hidden, setHidden] = useState<string[]>([]);
  const [lastHidden, setLastHidden] = useState<ApprovalItem | null>(null);
  const [banner, setBanner] = useState<ApprovalItem[]>([]);
  const [asked, setAsked] = useState<string | null>(null);
  const prev = useRef<ApprovalItem[] | null>(null);

  useEffect(() => setHidden(readHidden()), []);

  const data = polled?.load.state === "ok" ? polled.load.data : null;
  useEffect(() => {
    if (!data) return;
    if (prev.current) {
      const done = newlyDecided(prev.current, data);
      if (done.length) setBanner(done);
    }
    prev.current = data;
  }, [data]);

  const hide = (item: ApprovalItem) => {
    const next = [...new Set([...hidden, item.id])];
    setHidden(next);
    setLastHidden(item);
    try {
      sessionStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
    } catch {
      // storage refused: hidden for this view only
    }
  };
  const undo = () => {
    if (!lastHidden) return;
    const next = hidden.filter((id) => id !== lastHidden.id);
    setHidden(next);
    setLastHidden(null);
    try {
      sessionStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  return (
    <section className="ph-page" aria-labelledby="ph-apr-title">
      <header className="ph-page-head">
        <div>
          <p className="ph-brand">Demo Bank <span className="ph-concept">Concept demo</span></p>
          <h1 id="ph-apr-title" className="ph-title">Approvals</h1>
        </div>
        {polled ? (
          <button type="button" className="ph-icon-btn" aria-label="Refresh approvals" onClick={onRefresh} disabled={polled.refreshing}>
            <GlyphIcon name="refresh" />
          </button>
        ) : null}
      </header>
      <p className="ph-apr-how">{HOSTED_DEMO ? HOSTED_TEXT.approvalsHow.en : "Approve or deny in the Telegram message. This screen updates by itself."}</p>
      {HOSTED_DEMO ? <p className="ph-live-note"><span className="ph-src ph-src-demo">{HOSTED_TEXT.badge.en}</span> {HOSTED_TEXT.approvalsHow.ka}</p> : null}

      <div aria-live="polite">
        {banner.length ? (
          <div className="ph-banner" role="status">
            <div>
              {banner.map((b) => (
                <p key={b.id}>
                  <strong>{b.merchant} {b.amount}</strong> · {b.result}
                </p>
              ))}
            </div>
            <button type="button" className="ph-banner-ok" aria-label="Close result" onClick={() => setBanner([])}>OK</button>
          </div>
        ) : null}
      </div>

      {polled?.stale ? <p className="ph-stale" role="alert">Could not refresh: {polled.stale} Showing the last list.</p> : null}

      <Body
        polled={polled}
        hidden={hidden}
        asked={asked}
        onAsk={(id, approve) => {
          if (HOSTED_DEMO) decideDemoApproval(id, approve);
          setAsked(id);
          onRefresh();
        }}
        onHide={hide}
        onRetry={onRefresh}
      />

      {lastHidden ? (
        <div className="ph-undo" role="status">
          <span>{lastHidden.status === "pending" ? "Card hidden. It still waits in Telegram." : "Card hidden."}</span>
          <button type="button" className="ph-undo-btn" aria-label="Undo hide" onClick={undo}>Undo</button>
        </div>
      ) : null}
    </section>
  );
}

function Body(p: {
  polled: Polled<ApprovalItem[]> | null;
  hidden: string[];
  asked: string | null;
  onAsk: (id: string, approve: boolean) => void;
  onHide: (item: ApprovalItem) => void;
  onRetry: () => void;
}) {
  if (!p.polled) return <EmptyBlock title="No mandate connected" note="Sign a mandate in the wallet app on this device, or open this page with ?mandate=mnd_…" />;
  const { load } = p.polled;
  if (load.state === "loading") return <LoadingBlock label="Loading approvals…" />;
  if (load.state === "error") return <ErrorBlock message={load.message} onRetry={p.onRetry} />;
  const shown = load.data.filter((i) => !p.hidden.includes(i.id));
  const pending = shown.filter((i) => i.status === "pending");
  const decided = shown.filter((i) => i.status !== "pending");
  if (shown.length === 0) {
    return <EmptyBlock title="Nothing to approve" note={load.data.length ? "All cards are hidden." : "Payments above your approval limit appear here."} />;
  }
  return (
    <>
      {pending.length ? <Group title={`Waiting (${pending.length})`}>{pending.map((i) => <ApprovalCard key={i.id} item={i} asked={p.asked === i.id} onAsk={p.onAsk} onHide={p.onHide} />)}</Group> : null}
      {decided.length ? <Group title="Decided">{decided.map((i) => <ApprovalCard key={i.id} item={i} asked={false} onAsk={p.onAsk} onHide={p.onHide} />)}</Group> : null}
    </>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h2 className="ph-group">{title}</h2>
      <ul className="ph-apr-list">{children}</ul>
    </>
  );
}

export function ApprovalCard({ item, asked, onAsk, onHide }: { item: ApprovalItem; asked: boolean; onAsk: (id: string, approve: boolean) => void; onHide: (item: ApprovalItem) => void }) {
  const ref = useRef<HTMLLIElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; t: number; axis: "x" | "scroll" | null } | null>(null);
  const moved = useRef(false);
  const [dx, setDx] = useState(0);
  const [leaving, setLeaving] = useState<0 | 1 | -1>(0);

  const down = (e: ReactPointerEvent<HTMLLIElement>) => {
    if (leaving) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, axis: null };
    moved.current = false;
  };
  const move = (e: ReactPointerEvent<HTMLLIElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const ddx = e.clientX - d.x;
    if (d.axis === null) {
      d.axis = axisOf(ddx, e.clientY - d.y);
      if (d.axis === "x") e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (d.axis === "x") {
      moved.current = true;
      setDx(ddx);
    }
  };
  const up = (e: ReactPointerEvent<HTMLLIElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.axis !== "x") return;
    // The click that follows this pointerup is swallowed; afterwards clicks work again (keyboard, screen reader).
    setTimeout(() => (moved.current = false), 0);
    const ddx = e.clientX - d.x;
    const width = ref.current?.offsetWidth ?? 0;
    if (swipeOutcome({ dx: ddx, dy: 0, ms: e.timeStamp - d.t, width }) === "dismiss") {
      setLeaving(ddx < 0 ? -1 : 1);
      setTimeout(() => onHide(item), 180);
    } else setDx(0);
  };
  const cancel = () => {
    drag.current = null;
    moved.current = false;
    setDx(0);
  };

  const style = leaving
    ? { transform: `translateX(${leaving * 110}%)`, opacity: 0, transition: "transform 180ms ease-in, opacity 180ms ease-in" }
    : dx
      ? { transform: `translateX(${dx}px)`, opacity: Math.max(0.35, 1 - Math.abs(dx) / 400), transition: "none" }
      : undefined;

  return (
    <li
      ref={ref}
      className={`ph-apr ph-apr-${item.status}`}
      style={style}
      aria-label={item.label}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={cancel}
      onClickCapture={(e) => {
        // A swipe that started on a button must not press it.
        if (moved.current) {
          e.stopPropagation();
          e.preventDefault();
          moved.current = false;
        }
      }}
    >
      <div className="ph-apr-top">
        <div>
          <p className="ph-apr-merchant">{item.merchant}</p>
          <p className="ph-apr-amount">{item.amount}</p>
        </div>
        <button type="button" className="ph-apr-hide" aria-label={`Hide card: ${item.merchant} ${item.amount}`} onClick={() => onHide(item)}>
          <GlyphIcon name="close" />
        </button>
      </div>
      <ul className="ph-apr-reasons" aria-label="Reasons">
        {item.reasons.map((r) => <li key={r}>{r}</li>)}
      </ul>
      {item.status === "pending" ? (
        <>
          <p className="ph-apr-when">Requested {time(item.createdAt)} · expires {time(item.expiresAt)}</p>
          <div className="ph-apr-actions">
            <button type="button" className="ph-apr-btn ph-apr-approve" aria-label={`${HOSTED_DEMO ? "Approve (demo)" : "Approve in Telegram"}: ${item.merchant} ${item.amount}`} onClick={() => onAsk(item.id, true)}>
              {HOSTED_DEMO ? HOSTED_TEXT.approveDemo.en : "Approve in Telegram"}
            </button>
            <button type="button" className="ph-apr-btn ph-apr-deny" aria-label={`${HOSTED_DEMO ? "Deny (demo)" : "Deny in Telegram"}: ${item.merchant} ${item.amount}`} onClick={() => onAsk(item.id, false)}>
              {HOSTED_DEMO ? HOSTED_TEXT.denyDemo.en : "Deny in Telegram"}
            </button>
          </div>
          {asked && !HOSTED_DEMO ? <p className="ph-apr-note" role="status">Use the buttons in the Telegram message. This card updates when you decide.</p> : null}
        </>
      ) : (
        <p className={`ph-apr-result ph-apr-result-${item.status}`}>
          {item.result}
          {item.decidedAt ? <span> · {time(item.decidedAt)}</span> : null}
        </p>
      )}
    </li>
  );
}
