"use client";
// Demo panel: live service status (the only thing the web app can reach) + the planned demo actions, marked
// Under development until an endpoint exists for them.
import type { HealthRow, PanelSection } from "./demoPanel.ts";
import { UNDER_DEVELOPMENT } from "./demoPanel.ts";
import { GlyphIcon } from "./icons.tsx";
import type { Load } from "./live.ts";
import { BackBar, ErrorBlock, LoadingBlock } from "./states.tsx";

export function DemoPanelScreen({ load, onBack, onRefresh, sections = UNDER_DEVELOPMENT }: { load: Load<HealthRow[]>; onBack: () => void; onRefresh: () => void; sections?: readonly PanelSection[] }) {
  return (
    <section className="ph-page" aria-labelledby="ph-demo-title">
      <BackBar onBack={onBack} />
      <div className="ph-page-head ph-page-head-tight">
        <h1 id="ph-demo-title" className="ph-title">Demo panel</h1>
        <button type="button" className="ph-icon-btn" aria-label="Refresh service status" onClick={onRefresh} disabled={load.state === "loading"}>
          <GlyphIcon name="refresh" />
        </button>
      </div>
      <p className="ph-apr-how">For the presenter. Shows what is running; the demo actions arrive as their endpoints are built.</p>

      <h2 className="ph-group">Services <span className="ph-src ph-src-live">Live</span></h2>
      {load.state === "loading" ? (
        <LoadingBlock label="Checking services…" />
      ) : load.state === "error" ? (
        <ErrorBlock message={load.message} onRetry={onRefresh} />
      ) : (
        <ul className="ph-dl ph-svc" aria-label="Services">
          {load.data.map((s) => (
            <li key={s.id} className="ph-dl-row" aria-label={s.label}>
              <span aria-hidden="true">{s.name}</span>
              <span className={`ph-svc-state ${s.up ? "is-up" : "is-down"}`} aria-hidden="true">
                <i className="ph-svc-dot" />
                {s.up ? `Up · ${s.mode}` : "Not reachable"}
              </span>
            </li>
          ))}
        </ul>
      )}

      {sections.map((sec) => (
        <div key={sec.id}>
          <h2 className="ph-group">{sec.title}</h2>
          <ul className="ph-dl ph-ud-list">
            {sec.items.map((it) => (
              <li key={it.id} className="ph-ud-item">
                <span className="ph-ud-item-top">
                  <span className="ph-ud-item-title">{it.title}</span>
                  <span className="ph-ud-badge ph-ud-badge-sm">Under development</span>
                </span>
                <span className="ph-ud-item-note">{it.note}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
