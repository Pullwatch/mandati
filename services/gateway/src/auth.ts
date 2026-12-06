// Opt-in shared secret for deciding approvals (env APPROVER_TOKEN).
import { createHash, timingSafeEqual } from "node:crypto";

export const APPROVER_HEADER = "x-approver-token";

/** Constant-time comparison; hashing first makes both sides the same length. */
export function tokenMatches(expected: string, given: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(expected), digest(given));
}
