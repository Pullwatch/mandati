// !!! UNTESTED against the real TBC API !!!
// Written from the public docs (developers.tbcbank.ge) and only exercised against the simulator and fakes.
// No per-mandate cap exists on real TBC: lock #1 is a feature of the simulator.
import { createTpayRail } from "./client.ts";
import type { TbcRail } from "./types.ts";

/** Fixed on purpose: configuration must not be able to send the real credentials to another host. */
export const TBC_BASE_URL = "https://api.tbcbank.ge";

const REQUIRED = ["TBC_CLIENT_ID", "TBC_CLIENT_SECRET", "TBC_API_KEY"] as const;

export function createRealRail(env: Record<string, string | undefined>, deps: { fetch?: typeof fetch; now?: () => Date } = {}): TbcRail {
  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length) throw new Error(`TBC_MODE=tbc needs ${missing.join(", ")} in the environment`);
  return createTpayRail({
    mode: "tbc",
    baseUrl: TBC_BASE_URL,
    credentials: { clientId: env.TBC_CLIENT_ID!, clientSecret: env.TBC_CLIENT_SECRET!, apiKey: env.TBC_API_KEY! },
    ...deps,
  });
}
