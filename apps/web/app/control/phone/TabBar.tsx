"use client";
import { GlyphIcon } from "./icons.tsx";
import { TABS } from "./nav.ts";
import type { TabId } from "./nav.ts";

export function TabBar({ active, onSelect }: { active: TabId; onSelect: (tab: TabId) => void }) {
  return (
    <nav className="ph-tabbar" aria-label="Main">
      {TABS.map((t) => (
        <button
          key={t.id}
          type="button"
          className="ph-tab"
          aria-label={t.label}
          aria-current={t.id === active ? "page" : undefined}
          onClick={() => onSelect(t.id)}
        >
          <GlyphIcon name={t.id} />
          <span className="ph-tab-label" aria-hidden="true">{t.label}</span>
        </button>
      ))}
    </nav>
  );
}
