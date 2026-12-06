// Demo panel: what the web app can really reach today. Only the services' GET /health goes through the proxy;
// there is no endpoint for shop knobs, simulator faults or a Gateway switch, and the bypass demo's direct rail
// calls are refused by the proxy on purpose. Those items are listed as "Under development".
import type { Client } from "../../../lib/api.ts";
import type { ServiceName } from "../../../lib/proxy.ts";
import type { Load } from "./live.ts";

export const HEALTH_SERVICES: readonly { id: ServiceName; name: string }[] = [
  { id: "gateway", name: "Gateway" },
  { id: "agent", name: "Shopping agent" },
  { id: "tbc", name: "Bank simulator" },
  { id: "solana", name: "Solana adapter" },
];

const MODE: Record<string, string> = { real: "Real", mock: "Mock", devnet: "Devnet", unconfigured: "Not configured" };

export type HealthRow = { id: ServiceName; name: string; up: boolean; mode: string | null; label: string };

export function modeLabel(mode: string): string {
  return MODE[mode] ?? mode;
}

export async function loadHealth(client: Client): Promise<Load<HealthRow[]>> {
  const rows = await Promise.all(
    HEALTH_SERVICES.map(async ({ id, name }): Promise<HealthRow> => {
      try {
        const h = await client.health(id);
        const mode = modeLabel(h.mode);
        return { id, name, up: h.ok, mode, label: `${name}: ${h.ok ? "up" : "not ok"}, ${mode}` };
      } catch {
        return { id, name, up: false, mode: null, label: `${name}: not reachable` };
      }
    }),
  );
  return { state: "ok", data: rows };
}

export type PanelItem = { id: string; title: string; note: string };
export type PanelSection = { id: string; title: string; items: PanelItem[] };

/** Actions with no endpoint the web app can call today. Shown as Under development, never faked. */
export const UNDER_DEVELOPMENT: readonly PanelSection[] = [
  {
    id: "gateway",
    title: "Gateway on/off",
    items: [{ id: "gateway-switch", title: "Switch the Gateway off and on", note: "The Gateway has no switch endpoint. Its live status is shown above." }],
  },
  {
    id: "shops",
    title: "Shop knobs",
    items: [
      { id: "price-jump", title: "Price jump at checkout", note: "Shops have no knob endpoint yet." },
      { id: "poisoned-text", title: "Poisoned product description", note: "Shops have no knob endpoint yet." },
      { id: "out-of-stock", title: "Out of stock", note: "Shops have no knob endpoint yet." },
    ],
  },
  {
    id: "faults",
    title: "Simulator faults",
    items: [
      { id: "hold-declined", title: "Bank declines the hold", note: "The bank simulator has no fault endpoint yet." },
      { id: "capture-fails", title: "Capture fails", note: "The bank simulator has no fault endpoint yet." },
    ],
  },
  {
    id: "bypass",
    title: "Bypass demo",
    items: [
      { id: "bypass-bank", title: "Pay the bank directly, skipping the Gateway", note: "The web app may not call the rails directly. Run `pnpm redteam` on the laptop." },
      { id: "bypass-vault", title: "Pay the Solana vault directly", note: "The web app may not call the rails directly. Run `pnpm redteam` on the laptop." },
    ],
  },
];
