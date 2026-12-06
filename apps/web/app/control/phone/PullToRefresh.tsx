"use client";
// Pull down at the top of a scroll area to refresh. Touch uses non-passive touch events (so the page does not
// bounce instead); a mouse can drag too, for the desktop demo.
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { PULL_MIN_SPIN_MS, pullPhase, resist } from "./pull.ts";

export type PullState = { distance: number; refreshing: boolean };

export function usePullToRefresh(ref: RefObject<HTMLElement | null>, enabled: boolean, onRefresh: () => void): PullState {
  const [state, setState] = useState<PullState>({ distance: 0, refreshing: false });
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  const busy = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let startY: number | null = null;
    let distance = 0;

    const begin = (y: number) => {
      if (busy.current || el.scrollTop > 0) return;
      startY = y;
      distance = 0;
    };
    const move = (y: number, prevent: () => void) => {
      if (startY === null) return;
      const dy = y - startY;
      if (dy <= 0 || el.scrollTop > 0) {
        startY = null;
        if (distance) setState({ distance: 0, refreshing: false });
        distance = 0;
        return;
      }
      prevent();
      distance = resist(dy);
      setState({ distance, refreshing: false });
    };
    const end = () => {
      if (startY === null) return;
      startY = null;
      if (pullPhase(distance) !== "release") {
        distance = 0;
        setState({ distance: 0, refreshing: false });
        return;
      }
      busy.current = true;
      setState({ distance: 56, refreshing: true });
      refreshRef.current();
      setTimeout(() => {
        busy.current = false;
        distance = 0;
        setState({ distance: 0, refreshing: false });
      }, PULL_MIN_SPIN_MS);
    };

    const onTouchStart = (e: TouchEvent) => (e.touches.length === 1 ? begin(e.touches[0].clientY) : undefined);
    const onTouchMove = (e: TouchEvent) => move(e.touches[0].clientY, () => e.cancelable && e.preventDefault());
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      begin(e.clientY);
    };
    const onPointerMove = (e: PointerEvent) => (e.pointerType === "mouse" ? move(e.clientY, () => e.preventDefault()) : undefined);
    const onPointerUp = (e: PointerEvent) => (e.pointerType === "mouse" ? end() : undefined);

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    el.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
      el.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }, [ref, enabled]);

  return enabled ? state : { distance: 0, refreshing: false };
}

export function PullIndicator({ state }: { state: PullState }) {
  const phase = state.refreshing ? "refreshing" : pullPhase(state.distance);
  const text = phase === "refreshing" ? "Refreshing…" : phase === "release" ? "Release to refresh" : "Pull to refresh";
  return (
    <div className={`ph-pull ph-pull-${phase}`} style={{ height: state.distance }} aria-hidden={phase === "idle" ? "true" : undefined}>
      <span className="ph-pull-inner" role={phase === "refreshing" ? "status" : undefined}>
        {phase === "refreshing" ? <span className="ph-spinner ph-spinner-sm" aria-hidden="true" /> : <span className="ph-pull-arrow" aria-hidden="true">↓</span>}
        <span>{text}</span>
      </span>
    </div>
  );
}
