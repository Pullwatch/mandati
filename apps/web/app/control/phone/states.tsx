import type React from "react";
// Shared loading / error / empty blocks for live data.
export function LoadingBlock({ label }: { label: string }) {
  return (
    <div className="ph-state" role="status" aria-busy="true">
      <span className="ph-spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function ErrorBlock({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="ph-state ph-state-error">
      <p role="alert">{message}</p>
      <button type="button" className="ph-btn" aria-label="Retry" onClick={onRetry}>Retry</button>
    </div>
  );
}

export function EmptyBlock({ title, note }: { title: string; note?: string }) {
  return (
    <div className="ph-state">
      <p className="ph-state-title">{title}</p>
      {note ? <p className="ph-state-note">{note}</p> : null}
    </div>
  );
}

export function BackBar({ onBack }: { onBack: () => void }) {
  return (
    <header className="ph-bar">
      <button type="button" className="ph-back" onClick={onBack} aria-label="Back">
        <svg width="12" height="20" viewBox="0 0 12 20" aria-hidden="true">
          <path d="M10 2 2 10l8 8" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span>Back</span>
      </button>
    </header>
  );
}

/** External link (Solana Explorer): opens outside the app; the name says so. */
export function ExternalLink({ href, label, children }: { href: string; label: string; children: React.ReactNode }) {
  return (
    <a className="ph-ext" href={href} target="_blank" rel="noopener noreferrer" aria-label={`${label} (opens Solana Explorer)`}>
      {children}
    </a>
  );
}
