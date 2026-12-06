"use client";
// Loads on key change, then refreshes every intervalMs while the page is visible. Keeps the last good
// data during refreshes; a failed refresh after a success is reported as `stale`.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Load } from "./live.ts";

export type Polled<T> = { load: Load<T>; stale: string | null; refreshing: boolean };

export function usePoll<T>(key: string | null, loader: () => Promise<Load<T>>, intervalMs: number): [Polled<T> | null, () => void] {
  const [state, setState] = useState<{ key: string; polled: Polled<T> } | null>(null);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const runRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (key === null) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    setState({ key, polled: { load: { state: "loading" }, stale: null, refreshing: true } });

    const run = async () => {
      if (busy) return;
      busy = true;
      clearTimeout(timer);
      setState((s) => (s && s.key === key ? { key, polled: { ...s.polled, refreshing: true } } : s));
      const next = await loaderRef.current();
      busy = false;
      if (!live) return;
      setState((s) => {
        const prev = s && s.key === key ? s.polled : null;
        if (next.state === "error" && prev?.load.state === "ok") return { key, polled: { load: prev.load, stale: next.message, refreshing: false } };
        return { key, polled: { load: next, stale: null, refreshing: false } };
      });
      timer = setTimeout(() => {
        if (document.visibilityState === "visible") void run();
        else timer = setTimeout(() => void run(), intervalMs);
      }, intervalMs);
    };
    runRef.current = () => void run();
    void run();
    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [key, intervalMs]);

  const refresh = useCallback(() => runRef.current(), []);
  if (key === null) return [null, refresh];
  return [state?.key === key ? state.polled : { load: { state: "loading" }, stale: null, refreshing: true }, refresh];
}
