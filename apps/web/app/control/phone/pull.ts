// Pull-down-to-refresh and sheet swipe-down rules (pure, so they can be tested).
import { swipeOutcome } from "./swipe.ts";

export const PULL_THRESHOLD = 64; // px of (resisted) pull that triggers a refresh
export const PULL_MAX = 110;
export const PULL_MIN_SPIN_MS = 700; // keep the spinner long enough to be seen

/** Finger distance -> indicator distance: half speed, capped. */
export function resist(dy: number): number {
  return dy <= 0 ? 0 : Math.min(PULL_MAX, dy * 0.5);
}

export function pullPhase(distance: number): "idle" | "pull" | "release" {
  if (distance <= 0) return "idle";
  return distance >= PULL_THRESHOLD ? "release" : "pull";
}

/** A sheet closes when dragged down far (30% of its height) or fast enough. */
export function sheetShouldClose(dy: number, ms: number, height: number): boolean {
  return dy > 0 && swipeOutcome({ dx: dy, dy: 0, ms, width: height }) === "dismiss";
}
