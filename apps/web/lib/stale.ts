// A mandate this browser remembers but the Gateway no longer knows (the stack was restarted with a
// fresh database). Shown as a calm "earlier session" card, never as a raw error code.
import { ServiceError } from "./api.ts";

/** The browser keys that hold a remembered mandate: the wallet session and the demo run. */
export const STORED_MANDATE_KEYS = ["mandati.session.v1", "mandati.demo.v1"] as const;

const UNKNOWN = /MANDATE_NOT_FOUND|unknown mandate/i;

/** True for a Gateway "this mandate does not exist" answer, however it reached the app. */
export function isStaleMandate(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof ServiceError) return error.code === "MANDATE_NOT_FOUND" || (error.service === "gateway" && UNKNOWN.test(error.message));
  if (typeof error === "string") return UNKNOWN.test(error);
  if (error instanceof Error) return UNKNOWN.test(error.message);
  if (typeof error === "object") {
    const e = error as { code?: unknown; message?: unknown; error?: unknown };
    if (e.code === "MANDATE_NOT_FOUND") return true;
    if (typeof e.message === "string" && UNKNOWN.test(e.message)) return true;
    return e.error !== undefined && e.error !== error && isStaleMandate(e.error);
  }
  return false;
}

type Store = Pick<Storage, "removeItem">;

/** Forget the remembered mandate in every given store. A store that refuses access is skipped. */
export function clearStoredMandate(stores: readonly (Store | null | undefined)[]): void {
  for (const store of stores) {
    for (const key of STORED_MANDATE_KEYS) {
      try {
        store?.removeItem(key);
      } catch {
        // private window or blocked storage: nothing stored there to forget
      }
    }
  }
}
