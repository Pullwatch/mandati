// Navigation model for the phone: four tabs, and at most one feature screen opened on top of a tab.
import { FEATURE_NAMES, isFeatureId } from "./features.ts";
import type { FeatureId } from "./features.ts";
import { HOSTED_DEMO } from "../../../lib/hostedRoutes.ts";

export type TabId = "home" | "payments" | "approvals" | "more";
export type View = { tab: TabId; feature: FeatureId | null };

// A tab's root feature (payments, approvals) is its own screen; Home and More are lists.
export const TABS: readonly { id: TabId; label: string; root: FeatureId | null }[] = [
  { id: "home", label: "Home", root: null },
  { id: "payments", label: FEATURE_NAMES.payments, root: "payments" },
  { id: "approvals", label: FEATURE_NAMES.approvals, root: "approvals" },
  { id: "more", label: "More", root: null },
];

export const HOME_ITEMS: readonly FeatureId[] = ["mandate", "shop"];
const ALL_MORE: readonly FeatureId[] = ["vault", "audit", "demoPanel", "attackLab", "revoke"];
/** The demo panel checks live services: hidden in the hosted demo. */
export function moreItems(hosted: boolean): readonly FeatureId[] {
  return hosted ? ALL_MORE.filter((f) => f !== "demoPanel") : ALL_MORE;
}
export const MORE_ITEMS: readonly FeatureId[] = moreItems(HOSTED_DEMO);

export const HOME: View = { tab: "home", feature: null };

const TAB_IDS: readonly string[] = TABS.map((t) => t.id);
export function isTabId(value: unknown): value is TabId {
  return typeof value === "string" && TAB_IDS.includes(value);
}

export function rootOf(tab: TabId): FeatureId | null {
  return TABS.find((t) => t.id === tab)?.root ?? null;
}

// Where a feature lives: as a tab root, or opened from the Home or More list.
export function viewForFeature(feature: FeatureId): View {
  const tab = TABS.find((t) => t.root === feature);
  if (tab) return { tab: tab.id, feature: null };
  return { tab: MORE_ITEMS.includes(feature) ? "more" : "home", feature };
}

// Opening a feature from a tab: a tab-root feature switches to its tab; any other opens on top of the current tab.
export function openFrom(tab: TabId, feature: FeatureId): View {
  const owner = TABS.find((t) => t.root === feature);
  return owner ? { tab: owner.id, feature: null } : { tab, feature };
}

// The feature on screen, if any: an opened item, or the tab's own root feature.
export function featureOnScreen(view: View): FeatureId | null {
  return view.feature ?? rootOf(view.tab);
}

// Back closes an opened item; from a tab root it goes to Home.
export function backOf(view: View): View {
  if (view.feature) return { tab: view.tab, feature: null };
  return HOME;
}

export function sameView(a: View, b: View): boolean {
  return a.tab === b.tab && a.feature === b.feature;
}

export function parseView(params: { tab?: unknown; feature?: unknown }): View {
  if (isFeatureId(params.feature)) {
    const home = viewForFeature(params.feature);
    // A list tab (Home, More) may host any non-root feature, e.g. ?tab=home&feature=vault.
    if (home.feature && isTabId(params.tab) && rootOf(params.tab) === null) return { tab: params.tab, feature: home.feature };
    return home;
  }
  if (isTabId(params.tab)) return { tab: params.tab, feature: null };
  return HOME;
}

export function searchFor(view: View): string {
  if (view.feature) {
    return viewForFeature(view.feature).tab === view.tab ? `?feature=${view.feature}` : `?tab=${view.tab}&feature=${view.feature}`;
  }
  return view.tab === "home" ? "" : `?tab=${view.tab}`;
}
