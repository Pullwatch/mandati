"use client";
import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ServiceError } from "../lib/api.ts";
import { setSession } from "../lib/session.ts";
import { clearStoredMandate, isStaleMandate } from "../lib/stale.ts";
import { UI, t } from "../lib/text.ts";
import type { Tone } from "../lib/text.ts";

export function Chip({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`chip chip-${tone}`}>{children}</span>;
}

export function Notice({ tone, title, children }: { tone: Tone; title?: string; children?: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`} role={tone === "no" ? "alert" : "status"}>
      {title ? <strong>{title}</strong> : null}
      {children ? <span>{children}</span> : null}
    </div>
  );
}

/** What failed, with the service's own message so it can be fixed. */
export function Failure({ error, onRetry }: { error: unknown; onRetry?: (() => void) | undefined }) {
  if (!error) return null;
  if (isStaleMandate(error)) return <StaleMandate />;
  const detail = error instanceof ServiceError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error);
  return (
    <Notice tone="no" title={t(UI.failed)}>
      {error instanceof ServiceError ? <span className="notice-line">{t(error.kind === "down" ? UI.helpDown : error.kind === "shape" ? UI.helpShape : UI.helpRefused)}</span> : null}
      {" "}
      <span lang="en" className="small notice-line">{detail}</span>
      {onRetry ? <button type="button" className="btn btn-quiet" onClick={onRetry}>{t(UI.retry)}</button> : null}
    </Notice>
  );
}

/** The Gateway does not know the remembered mandate (the stack restarted): offer a clean start. */
export function StaleMandate() {
  const router = useRouter();
  function reset() {
    const stores = [() => localStorage, () => sessionStorage].map((get) => {
      try {
        return get();
      } catch {
        return null;
      }
    });
    clearStoredMandate(stores);
    setSession(null);
    router.push("/");
  }
  return (
    <div className="notice notice-idle stale" role="status">
      <strong>{t(UI.staleTitle)}</strong>
      <span className="small" lang="en">{UI.staleTitle.en}</span>
      <span className="notice-line">{t(UI.staleBody)}</span>
      <button type="button" className="btn btn-primary" onClick={reset}>{t(UI.staleReset)}</button>
    </div>
  );
}

export function Loading() {
  return <p className="loading muted" role="status">{t(UI.loading)}</p>;
}

/** Page header: big title, small grey subtitle, the page's one primary action on the right. */
export function PageHead({ title, sub, action, children }: { title: ReactNode; sub?: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="page-title">
        <h1>{title}</h1>
        {sub ? <p className="sub">{sub}</p> : null}
        {children}
      </div>
      {action ? <div className="page-action">{action}</div> : null}
    </header>
  );
}

/** A quiet line drawing for empty states: a blank slip with a pen. Decorative only. */
export function EmptyArt() {
  return (
    <svg className="empty-art" viewBox="0 0 120 80" aria-hidden="true" focusable="false">
      <path d="M22 12h52l12 12v44H22z" />
      <path d="M74 12v12h12" />
      <path d="M32 34h36M32 44h28M32 54h20" />
      <path d="M80 62l18-18 6 6-18 18h-6z" />
      <path d="M94 48l6 6" />
      <path d="M8 72h104" />
    </svg>
  );
}
