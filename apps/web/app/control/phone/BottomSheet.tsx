"use client";
// Bottom sheet dialog: slides up over the whole phone screen. Escape or the backdrop closes it (unless busy).
import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { sheetShouldClose } from "./pull.ts";
import { axisOf } from "./swipe.ts";

export function BottomSheet({ title, open, busy = false, onClose, children }: { title: string; open: boolean; busy?: boolean; onClose: () => void; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  // Swipe down to close.
  const drag = useRef<{ id: number; x: number; y: number; t: number; axis: "x" | "scroll" | null } | null>(null);
  const moved = useRef(false);
  const [dy, setDy] = useState(0);

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (busy) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, axis: null };
    moved.current = false;
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const ddy = e.clientY - d.y;
    if (d.axis === null) {
      // "scroll" here means vertical: the sheet itself does not scroll.
      d.axis = axisOf(e.clientX - d.x, ddy);
      if (d.axis === "scroll") e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (d.axis === "scroll") {
      moved.current = true;
      setDy(Math.max(0, ddy));
    }
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.axis !== "scroll") return;
    const ddy = e.clientY - d.y;
    setDy(0);
    // The click that follows this pointerup is swallowed; afterwards clicks work again (keyboard, screen reader).
    setTimeout(() => (moved.current = false), 0);
    if (sheetShouldClose(ddy, e.timeStamp - d.t, panel.current?.offsetHeight ?? 0)) onClose();
  };

  useEffect(() => {
    if (!open) return;
    // A [data-autofocus] control gets focus first (Cancel, for actions that cannot be undone).
    (panel.current?.querySelector<HTMLElement>("[data-autofocus]") ?? panel.current?.querySelector<HTMLElement>("button, [href]"))?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open) return null;
  return (
    <div className="ph-sheet-layer">
      <button type="button" className="ph-sheet-backdrop" aria-label="Close" onClick={busy ? undefined : onClose} tabIndex={-1} />
      <div
        className="ph-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ph-sheet-title"
        ref={panel}
        style={dy ? { transform: `translateY(${dy}px)`, transition: "none" } : undefined}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => {
          drag.current = null;
          moved.current = false;
          setDy(0);
        }}
        onClickCapture={(e) => {
          // A swipe that started on a button must not press it.
          if (moved.current) {
            e.stopPropagation();
            e.preventDefault();
            moved.current = false;
          }
        }}
      >
        <span className="ph-sheet-grip" aria-hidden="true" />
        <h2 id="ph-sheet-title" className="ph-sheet-title">{title}</h2>
        {children}
      </div>
    </div>
  );
}
