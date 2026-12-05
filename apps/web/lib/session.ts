// What this browser remembers: the mandate it signed and its latest run. `source` records whether the
// real Gateway ever saw the mandate; a live mandate is never answered with mock data.
import { z } from "zod";
import { Cart, SignedMandate } from "@mandati/shared";

export const Source = z.enum(["live", "mock"]);
export type Source = z.infer<typeof Source>;

const MockRunSchema = z.object({
  runId: z.string(),
  mandateId: z.string(),
  startedAt: z.string(),
  approval: z.enum(["pending", "approved", "denied"]),
  carts: z.array(Cart),
  orderIds: z.array(z.string()),
});

export const Session = z.object({
  signed: SignedMandate,
  mandateHash: z.string(),
  source: Source,
  /** Mock mandates only. */
  revokedAt: z.string().nullable(),
  mockRuns: z.array(MockRunSchema),
  run: z.object({ runId: z.string(), source: Source, request: z.string() }).nullable(),
});
export type Session = z.infer<typeof Session>;

const KEY = "mandati.session.v1";
const listeners = new Set<() => void>();
let cache: { raw: string | null; value: Session | null } = { raw: null, value: null };
let memory: string | null = null; // used when the browser refuses storage

function read(): string | null {
  try {
    return localStorage.getItem(KEY) ?? memory;
  } catch {
    return memory;
  }
}

export function getSession(): Session | null {
  const raw = read();
  if (raw !== cache.raw) {
    let value: Session | null = null;
    try {
      value = raw ? Session.parse(JSON.parse(raw)) : null;
    } catch {
      value = null;
    }
    cache = { raw, value };
  }
  return cache.value;
}

export function setSession(next: Session | null): void {
  memory = next ? JSON.stringify(next) : null;
  try {
    if (memory) localStorage.setItem(KEY, memory);
    else localStorage.removeItem(KEY);
  } catch {
    // private window: keep it in memory
  }
  listeners.forEach((l) => l());
}

export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}
