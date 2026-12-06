// Browser side: ask the lab route to fire one scenario and accept only a well-formed result.
import { parseRunResult } from "./contracts.ts";
import type { RunResult, ScenarioId } from "./contracts.ts";

export type LabReply = { ok: true; result: RunResult } | { ok: false; detail: string };

export async function fireScenario(scenario: ScenarioId, doFetch: typeof fetch = fetch): Promise<LabReply> {
  let res: Response;
  try {
    res = await doFetch("/api/attack-lab/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scenario }), cache: "no-store" });
  } catch {
    return { ok: false, detail: "the web server did not answer" };
  }
  const body: unknown = await res.json().catch(() => undefined);
  const result = res.ok ? parseRunResult(body) : null;
  if (!result || result.scenario !== scenario) return { ok: false, detail: `unusable answer (HTTP ${res.status})` };
  return { ok: true, result };
}
