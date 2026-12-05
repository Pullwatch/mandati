"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getSession, subscribeSession } from "../lib/session.ts";
import type { Session } from "../lib/session.ts";

/** undefined while rendering on the server and before hydration. */
export function useSession(): Session | null | undefined {
  return useSyncExternalStore<Session | null | undefined>(subscribeSession, getSession, () => undefined);
}

export type Polled<T> = { data: T | undefined; error: unknown; refresh: () => void };

/**
 * Runs `load` now and then every `intervalMs` (null = once). `key` identifies what is loaded: a new key
 * drops old data. A failed refresh keeps the last data and reports the error.
 */
export function usePoll<T>(key: string | null, load: () => Promise<T>, intervalMs: number | null): Polled<T> {
  const [state, setState] = useState<{ key: string | null; data?: T; error: unknown }>({ key: null, error: null });
  const [tick, setTick] = useState(0);
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });
  useEffect(() => {
    if (key === null) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      try {
        const data = await latest.current();
        if (alive) setState({ key, data, error: null });
      } catch (error) {
        if (alive) setState((s) => ({ key, ...(s.key === key && s.data !== undefined ? { data: s.data } : {}), error }));
      }
      if (alive && intervalMs !== null) timer = setTimeout(run, intervalMs);
    };
    void run();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [key, intervalMs, tick]);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  const current = state.key === key;
  return { data: current ? state.data : undefined, error: current ? state.error : null, refresh };
}
