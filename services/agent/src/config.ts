// Env -> modes. "rules" needs no key; "api" calls an OpenAI-compatible endpoint.
import { openAiCompatible } from "./llm.ts";
import type { LlmFn } from "./llm.ts";

export type Mode = "rules" | "api";
type Env = Record<string, string | undefined>;

function mode(env: Env, name: string): Mode {
  const v = env[name]?.trim() || "rules";
  if (v !== "rules" && v !== "api") throw new Error(`${name} must be "rules" or "api", got "${v}"`);
  return v;
}

function required(env: Env, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`${name} is required in api mode`);
  return v;
}

function llmFor(env: Env, modeName: string, modelName: string): LlmFn | undefined {
  if (mode(env, modeName) === "rules") return undefined;
  return openAiCompatible({
    baseUrl: required(env, "LLM_BASE_URL"),
    apiKey: required(env, "LLM_API_KEY"),
    model: required(env, modelName),
  });
}

/** undefined = rules mode. Throws at startup if api mode is half configured. */
export function llmFromEnv(env: Env = process.env): { extractor: LlmFn | undefined; planner: LlmFn | undefined } {
  return { extractor: llmFor(env, "EXTRACTOR", "EXTRACTOR_MODEL"), planner: llmFor(env, "PLANNER", "PLANNER_MODEL") };
}
