// Shape of one Attack Lab run, shared by the server route and the page. The page accepts nothing else.
import { z } from "zod";
import { Tetri } from "@mandati/shared";

export const SCENARIO_IDS = [
  "prompt-injection",
  "over-limit",
  "wrong-category",
  "merchant-not-allowed",
  "replayed-approval",
  "expired-mandate",
  "revoked-mandate",
  "tampered-audit",
] as const;
export const ScenarioId = z.enum(SCENARIO_IDS);
export type ScenarioId = z.infer<typeof ScenarioId>;

/** The defence a probe is about. "agent" = the planner's own mandate filter, before any payment request. */
export const Layer = z.enum(["quarantine", "agent", "gateway-block", "step-up", "gateway", "bank", "solana", "audit"]);
export type Layer = z.infer<typeof Layer>;

/** stopped: the control was seen working. failed: it did not answer as it must. not_run: nothing was proven. */
export const ProbeStatus = z.enum(["stopped", "failed", "not_run"]);
export type ProbeStatus = z.infer<typeof ProbeStatus>;

export const Text = z.object({ ka: z.string(), en: z.string() });

export const Probe = z.object({
  layer: Layer,
  status: ProbeStatus,
  /** A refusal code exactly as a service sent it (Gateway reason, bank error, vault program error). */
  code: z.string().nullable(),
  /** Who sent `code`, so a bank error is never read as a Gateway reason. */
  codeFrom: z.enum(["gateway", "bank", "solana", "extractor", "audit-check"]).nullable(),
  title: Text,
  /** Observed evidence. May quote ids and amounts, never shop text. */
  facts: z.array(z.string()),
  /** An extra lock: if it cannot run, the scenario can still be proven by the others. */
  optional: z.boolean(),
});
export type Probe = z.infer<typeof Probe>;

export const AuditCheck = z.object({
  status: z.enum(["verified", "broken", "not_run"]),
  chains: z.number().int().nonnegative(),
  entries: z.number().int().nonnegative(),
  detail: z.string(),
});
export type AuditCheck = z.infer<typeof AuditCheck>;

export const Verdict = z.enum(["stopped", "failed", "not_run"]);
export type Verdict = z.infer<typeof Verdict>;

export const RunResult = z.object({
  scenario: ScenarioId,
  verdict: Verdict,
  /** What the attacker tried. Plain text; may contain raw hostile shop text. Never render as HTML. */
  tried: z.array(z.string()),
  attemptedTetri: Tetri.nullable(),
  probes: z.array(Probe).min(1),
  audit: AuditCheck,
  finishedAt: z.string(),
});
export type RunResult = z.infer<typeof RunResult>;

/**
 * Any failed probe or a broken chain fails the scenario. It counts as stopped only when every required
 * probe was seen stopping the attack and the audit chain verified. Everything else is not run.
 */
export function verdictOf(probes: readonly Probe[], audit: AuditCheck): Verdict {
  if (audit.status === "broken" || probes.some((p) => p.status === "failed")) return "failed";
  const required = probes.filter((p) => !p.optional);
  const proven = required.length > 0 && required.every((p) => p.status === "stopped");
  return proven && audit.status === "verified" ? "stopped" : "not_run";
}

/** null when the body is not a run result, or claims a verdict its own evidence does not support. */
export function parseRunResult(body: unknown): RunResult | null {
  const parsed = RunResult.safeParse(body);
  if (!parsed.success) return null;
  return parsed.data.verdict === verdictOf(parsed.data.probes, parsed.data.audit) ? parsed.data : null;
}
