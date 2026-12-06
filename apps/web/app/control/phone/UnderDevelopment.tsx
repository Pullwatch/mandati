"use client";
// Reusable placeholder for any feature that is not ready yet.
import { FEATURE_NAMES } from "./features.ts";
import type { FeatureId } from "./features.ts";

export function UnderDevelopment({ feature, onBack }: { feature: FeatureId; onBack: () => void }) {
  return (
    <section className="ph-ud" aria-labelledby="ph-ud-title">
      <header className="ph-bar">
        <button type="button" className="ph-back" onClick={onBack} aria-label="Back">
          <svg width="12" height="20" viewBox="0 0 12 20" aria-hidden="true">
            <path d="M10 2 2 10l8 8" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>Back</span>
        </button>
      </header>
      <div className="ph-ud-body">
        <div className="ph-ud-mark" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
            <circle cx="14" cy="14" r="12" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="4 4" />
          </svg>
        </div>
        <h1 id="ph-ud-title" className="ph-ud-title">{FEATURE_NAMES[feature]}</h1>
        <p className="ph-ud-badge">Under development</p>
        <p className="ph-ud-note">This part of the concept demo is not built yet.</p>
      </div>
    </section>
  );
}
