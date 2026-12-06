// Swipe-to-dismiss decision for a card: far enough, or fast enough, in either direction.
export const SWIPE_DISTANCE = 0.35; // of the card width
export const SWIPE_VELOCITY = 0.6; // px per ms
export const SWIPE_SLOP = 10; // px before a drag counts as horizontal

export type Drag = { dx: number; dy: number; ms: number; width: number };

/** null while the gesture is still undecided; "scroll" when it is vertical (leave it to the page). */
export function axisOf(dx: number, dy: number): "x" | "scroll" | null {
  if (Math.abs(dx) < SWIPE_SLOP && Math.abs(dy) < SWIPE_SLOP) return null;
  return Math.abs(dx) > Math.abs(dy) ? "x" : "scroll";
}

export function swipeOutcome({ dx, ms, width }: Drag): "dismiss" | "snap" {
  if (width <= 0) return "snap";
  const far = Math.abs(dx) >= width * SWIPE_DISTANCE;
  const fast = ms > 0 && Math.abs(dx) / ms >= SWIPE_VELOCITY && Math.abs(dx) >= width * 0.15;
  return far || fast ? "dismiss" : "snap";
}
