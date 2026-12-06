"use client";
// Runs a loader when its key changes or on retry; ignores answers that arrive after the key moved on.
import { useCallback, useEffect, useState } from "react";
import type { Load } from "./live.ts";

export function useLoad<T>(key: string | null, loader: () => Promise<Load<T>>): [Load<T> | null, () => void] {
  const [result, setResult] = useState<{ key: string; load: Load<T> } | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (key === null) return;
    let live = true;
    setResult({ key, load: { state: "loading" } });
    loader().then((load) => {
      if (live) setResult({ key, load });
    });
    return () => {
      live = false;
    };
    // loader is recreated each render; key and nonce decide when to load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, nonce]);

  const retry = useCallback(() => setNonce((n) => n + 1), []);
  if (key === null) return [null, retry];
  return [result?.key === key ? result.load : { state: "loading" }, retry];
}
