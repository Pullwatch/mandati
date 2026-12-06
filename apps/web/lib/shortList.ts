// Long lists (raw poisoned shop text in the Attack Lab) show the first few items and a toggle.

export const SHORT_LIST_LIMIT = 3;

/** The items to draw: all when open, otherwise the first `limit`. Nothing is dropped from the data. */
export function visibleItems<T>(items: readonly T[], open: boolean, limit: number = SHORT_LIST_LIMIT): readonly T[] {
  return open || items.length <= limit ? items : items.slice(0, limit);
}

/** How many items the toggle would reveal; 0 means no toggle is needed. */
export const hiddenCount = (total: number, limit: number = SHORT_LIST_LIMIT): number => Math.max(0, total - limit);
