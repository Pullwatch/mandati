// Attack lab on the phone: the same runs as /attack-lab and the "legit vs unauthorized" compare, through
// their existing API routes (POST /api/attack-lab/run, POST /api/versus). Those routes pick every mandate,
// amount and id themselves; the phone only sends a scenario name. Results are parsed by K2's contracts.
import { fireScenario } from "../../../lib/attacklab/client.ts";
import { SCENARIO_IDS } from "../../../lib/attacklab/contracts.ts";
import type { ScenarioId, RunResult } from "../../../lib/attacklab/contracts.ts";
import { SCENARIO_TEXT } from "../../../lib/attacklab/text.ts";
import { runVersus } from "../../../lib/versus/client.ts";
import { CASE_IDS } from "../../../lib/versus/contracts.ts";
import type { CaseId, VersusResult } from "../../../lib/versus/contracts.ts";
import { CASE_TEXT } from "../../../lib/versus/text.ts";

export type LabKind = "attack" | "versus";
export type LabItem = { key: string; kind: LabKind; id: string; name: string; what: string };

/** BLOCKED / PASS are good outcomes; FAIL means a lock did not hold; NOT RUN means nothing was proven. */
export type Outcome = "PASS" | "BLOCKED" | "BLOCKED (app only)" | "FAIL" | "NOT RUN";
export const OUTCOME_TONE: Record<Outcome, "ok" | "wait" | "bad"> = {
  PASS: "ok",
  BLOCKED: "ok",
  "BLOCKED (app only)": "wait",
  FAIL: "bad",
  "NOT RUN": "wait",
};

export const LAB_ITEMS: readonly LabItem[] = [
  ...CASE_IDS.map((id) => ({ key: `versus:${id}`, kind: "versus" as const, id, name: CASE_TEXT[id].name.en, what: CASE_TEXT[id].what.en })),
  ...SCENARIO_IDS.map((id) => ({ key: `attack:${id}`, kind: "attack" as const, id, name: SCENARIO_TEXT[id].name.en, what: SCENARIO_TEXT[id].attack.en })),
];

export type LabResult = {
  outcome: Outcome;
  /** Plain text. Can quote raw hostile shop text: render as text only. */
  tried: string[];
  evidence: { layer: string; status: string; code: string | null; facts: string[] }[];
  audit: string;
};

export type LabReply = { ok: true; result: LabResult } | { ok: false; detail: string };

export function attackOutcome(verdict: RunResult["verdict"]): Outcome {
  return verdict === "stopped" ? "BLOCKED" : verdict === "failed" ? "FAIL" : "NOT RUN";
}

export function versusOutcome(verdict: VersusResult["verdict"]): Outcome {
  switch (verdict) {
    case "paid":
      return "PASS";
    case "rejected":
      return "BLOCKED";
    case "rejected_app":
      return "BLOCKED (app only)";
    case "failed":
      return "FAIL";
    default:
      return "NOT RUN";
  }
}

const auditLine = (a: RunResult["audit"]) => `Audit chain ${a.status === "verified" ? "verifies" : a.status === "broken" ? "BROKEN" : "not checked"}: ${a.chains} chain(s), ${a.entries} entries`;

export function fromAttack(r: RunResult): LabResult {
  return {
    outcome: attackOutcome(r.verdict),
    tried: [...r.tried],
    evidence: r.probes.map((p) => ({ layer: p.title.en, status: p.status, code: p.code, facts: [...p.facts] })),
    audit: auditLine(r.audit),
  };
}

export function fromVersus(r: VersusResult): LabResult {
  const chain = { layer: r.chain.title.en, status: r.chain.status, code: r.chain.code, facts: [...r.chain.facts] };
  return {
    outcome: versusOutcome(r.verdict),
    tried: [...r.tried],
    evidence: [...r.app.map((p) => ({ layer: p.title.en, status: p.status, code: p.code, facts: [...p.facts] })), chain],
    audit: auditLine(r.audit),
  };
}

export async function runLabItem(item: LabItem, doFetch: typeof fetch = fetch): Promise<LabReply> {
  if (item.kind === "attack") {
    const r = await fireScenario(item.id as ScenarioId, doFetch);
    return r.ok ? { ok: true, result: fromAttack(r.result) } : r;
  }
  const r = await runVersus(item.id as CaseId, doFetch);
  return r.ok ? { ok: true, result: fromVersus(r.result) } : r;
}
