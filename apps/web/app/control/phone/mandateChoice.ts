// Which mandate the phone shows, and where that choice is kept. The key belongs to the control room;
// the wallet app's own session (koiafk, lib/session.ts) is only read, never written.
import { MandateId } from "@mandati/shared";

export const STORAGE_KEY = "mandati.control.phone.mandateId.v1";

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function isMandateId(value: unknown): value is string {
  return typeof value === "string" && MandateId.safeParse(value).success;
}

/** What the user typed -> a mandate id, or why not. Spaces and a pasted ?mandate= link are tolerated. */
export function parseMandateInput(raw: string): { ok: true; id: string } | { ok: false; message: string } {
  let s = raw.trim();
  const fromLink = /[?&]mandate=([^&#\s]+)/.exec(s);
  if (fromLink) s = decodeURIComponent(fromLink[1]);
  if (!s) return { ok: false, message: "Enter a mandate id." };
  if (!s.startsWith("mnd_")) return { ok: false, message: "A mandate id starts with mnd_." };
  if (!isMandateId(s)) return { ok: false, message: "This is not a valid mandate id." };
  return { ok: true, id: s };
}

export function readStored(storage: KV | null): string | null {
  try {
    const v = storage?.getItem(STORAGE_KEY) ?? null;
    return isMandateId(v) ? v : null;
  } catch {
    return null;
  }
}

export function writeStored(storage: KV | null, id: string): void {
  try {
    storage?.setItem(STORAGE_KEY, id);
  } catch {
    // storage refused (private window): the choice lasts for this visit only
  }
}

export function clearStored(storage: KV | null): void {
  try {
    storage?.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

export type Initial = { id: string | null; source: "url" | "stored" | null; paramError: string | null };

/** On first load: a valid ?mandate= wins (and is remembered), else the remembered one, else nothing. */
export function initialMandate(param: unknown, stored: string | null): Initial {
  if (param !== undefined && param !== null && param !== "") {
    if (isMandateId(param)) return { id: param, source: "url", paramError: null };
    const paramError = "The mandate id in the link is not valid.";
    return stored ? { id: stored, source: "stored", paramError } : { id: null, source: null, paramError };
  }
  return stored ? { id: stored, source: "stored", paramError: null } : { id: null, source: null, paramError: null };
}

/** The demo mandate from NEXT_PUBLIC_DEMO_MANDATE_ID, if it is set and valid. */
export function demoMandateFromEnv(value: string | undefined): string | null {
  const v = value?.trim();
  return v && isMandateId(v) ? v : null;
}
