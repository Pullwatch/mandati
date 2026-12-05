"use client";
import type { ReactNode } from "react";
import { ServiceError } from "../lib/api.ts";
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
export function Failure({ error }: { error: unknown }) {
  if (!error) return null;
  const detail = error instanceof ServiceError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error);
  return (
    <Notice tone="no" title={t(UI.failed)}>
      <span lang="en">{detail}</span>
    </Notice>
  );
}

export function Loading() {
  return <p className="muted" role="status">{t(UI.loading)}</p>;
}
