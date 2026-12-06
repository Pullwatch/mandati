// Browser side: ask the versus route to run one case and accept only a well-formed result.
import { parseVersusResult } from "./contracts.ts";
import type { CaseId, VersusResult } from "./contracts.ts";

export type VersusReply = { ok: true; result: VersusResult } | { ok: false; detail: string };

export async function runVersus(id: CaseId, doFetch: typeof fetch = fetch): Promise<VersusReply> {
  let res: Response;
  try {
    res = await doFetch("/api/versus", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ case: id }), cache: "no-store" });
  } catch {
    return { ok: false, detail: "the web server did not answer" };
  }
  const body: unknown = await res.json().catch(() => undefined);
  const result = res.ok ? parseVersusResult(body) : null;
  if (!result || result.case !== id) return { ok: false, detail: `unusable answer (HTTP ${res.status})` };
  return { ok: true, result };
}
