// Which parts of the running stack are real, which are mock, and which are down: decided only from each
// service's own /health. Nothing is assumed to be real.
import { z } from "zod";
import { Health } from "./contracts.ts";
import { DEFAULT_SERVICE_URLS } from "./proxy.ts";
import type { Text } from "./text.ts";

const T = (ka: string, en: string): Text => ({ ka, en });

export const PART_IDS = ["gateway", "agent", "bank", "shops", "approver", "solana"] as const;
export const PartId = z.enum(PART_IDS);
export type PartId = z.infer<typeof PartId>;

export const PartState = z.enum(["real", "mock", "down"]);
export type PartState = z.infer<typeof PartState>;

export const Part = z.object({ id: PartId, state: PartState, note: z.object({ ka: z.string(), en: z.string() }) });
export type Part = z.infer<typeof Part>;

export const StackStatus = z.object({ parts: z.array(Part), checkedAt: z.string() });
export type StackStatus = z.infer<typeof StackStatus>;

export type StatusUrls = { gateway: string; agent: string; tbc: string; solana: string; approver: string; shops: string[] };

export function statusUrls(env: Record<string, string | undefined> = process.env): StatusUrls {
  const pick = (value: string | undefined, fallback: string) => (value || fallback).replace(/\/+$/, "");
  const shops = env.NEXT_PUBLIC_SHOP_URLS?.split(",").map((s) => s.trim()).filter(Boolean);
  return {
    gateway: pick(env.NEXT_PUBLIC_GATEWAY_URL, DEFAULT_SERVICE_URLS.gateway),
    agent: pick(env.NEXT_PUBLIC_AGENT_URL, DEFAULT_SERVICE_URLS.agent),
    tbc: pick(env.NEXT_PUBLIC_TBC_URL, DEFAULT_SERVICE_URLS.tbc),
    solana: pick(env.NEXT_PUBLIC_SOLANA_URL, DEFAULT_SERVICE_URLS.solana),
    approver: pick(env.NEXT_PUBLIC_APPROVER_URL, "http://localhost:4600"),
    shops: shops?.length ? shops : ["http://localhost:5001", "http://localhost:5002", "http://localhost:5003"],
  };
}

const AgentHealth = Health.extend({ extractor: z.string().optional(), planner: z.string().optional() });

type Probe = z.infer<typeof AgentHealth> | null;

async function health(base: string, doFetch: typeof fetch, timeoutMs: number): Promise<Probe> {
  try {
    const res = await doFetch(`${base}/health`, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    const parsed = AgentHealth.safeParse(await res.json());
    return res.ok && parsed.success && parsed.data.ok ? parsed.data : null;
  } catch {
    return null;
  }
}

const down = (id: PartId): Part => ({ id, state: "down", note: T("არ პასუხობს", "not answering") });
const part = (id: PartId, state: PartState, ka: string, en: string): Part => ({ id, state, note: T(ka, en) });

export async function readStack(urls: StatusUrls = statusUrls(), doFetch: typeof fetch = fetch, timeoutMs = 2500): Promise<StackStatus> {
  const read = (base: string) => health(base, doFetch, timeoutMs);
  const [gateway, agent, bank, approver, solana, ...shops] = await Promise.all([urls.gateway, urls.agent, urls.tbc, urls.approver, urls.solana, ...urls.shops].map(read));
  const up = shops.filter((s) => s !== null);

  const parts: Part[] = [
    !gateway ? down("gateway") : gateway.mode === "real"
      ? part("gateway", "real", "ფიქსირებული წესები, ბაზა ამ კომპიუტერზე", "fixed rules, database on this machine")
      : part("gateway", "mock", `რეჟიმი: ${gateway.mode}`, `mode: ${gateway.mode}`),
    !agent ? down("agent") : agent.extractor === "api" || agent.planner === "api"
      ? part("agent", "real", "იყენებს ენობრივ მოდელს", "uses a language model")
      : part("agent", "real", "წესებით მუშაობს, ენობრივი მოდელის გარეშე", "runs on rules, no language model"),
    !bank ? down("bank") : bank.mode === "real"
      ? part("bank", "real", "ბანკის რეალური რეჟიმი", "bank in real mode")
      : part("bank", "mock", "TBC სიმულატორი, ნამდვილი ფული არ არის", "TBC simulator, no real money"),
    up.length < urls.shops.length
      ? part("shops", "down", `პასუხობს ${up.length}/${urls.shops.length}`, `${up.length} of ${urls.shops.length} answering`)
      : up.every((s) => s.mode === "real")
        ? part("shops", "real", "ნამდვილი მაღაზიები", "real shops")
        : part("shops", "mock", "გამოგონილი მაღაზიები და ფასები", "made-up shops and prices"),
    !approver ? down("approver") : approver.mode === "mock"
      ? part("approver", "mock", "Telegram არ არის მიერთებული", "no Telegram connected")
      : part("approver", "real", "ნამდვილი Telegram ბოტი", "a real Telegram bot"),
    !solana ? down("solana") : solana.mode === "unconfigured"
      ? part("solana", "down", "ამ კომპიუტერზე devnet გასაღებები არ არის", "no devnet keys on this machine")
      : part("solana", "real", `${solana.mode}, სატესტო ტოკენი`, `${solana.mode}, test token`),
  ];
  return { parts, checkedAt: new Date().toISOString() };
}

export const PART_NAME: Record<PartId, Text> = {
  gateway: T("Gateway", "Gateway"),
  agent: T("აგენტი", "Agent"),
  bank: T("ბანკი", "Bank"),
  shops: T("მაღაზიები", "Shops"),
  approver: T("დასტურის ბოტი", "Approver bot"),
  solana: T("Solana", "Solana"),
};

export const STATE_NAME: Record<PartState, Text> = {
  real: T("ნამდვილი", "REAL"),
  mock: T("სიმულაცია", "MOCK"),
  down: T("გათიშული", "DOWN"),
};

export const STATUS_TEXT = {
  title: T("რა არის ნამდვილი", "Real vs mock"),
  checking: T("სერვისები მოწმდება…", "Checking services…"),
  unknown: T("სერვისების მდგომარეობა უცნობია: ვებ-სერვერი არ პასუხობს.", "Service status unknown: the web server is not answering."),
} satisfies Record<string, Text>;
