"use client";
// Phone frame: bezel on desktop, full screen on a phone. Status bar (time, signal, battery) and home indicator
// are decoration only; signal and battery are static, not read from the device.
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

function useClock(): string {
  const [time, setTime] = useState("");
  useEffect(() => {
    const fmt = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    setTime(fmt());
    const id = setInterval(() => setTime(fmt()), 10_000);
    return () => clearInterval(id);
  }, []);
  return time;
}

function StatusBar() {
  const time = useClock();
  return (
    <div className="ph-status" aria-hidden="true">
      <span className="ph-time">{time}</span>
      <span className="ph-icons">
        <svg width="18" height="12" viewBox="0 0 18 12" aria-hidden="true">
          <rect x="0" y="8" width="3" height="4" rx="1" />
          <rect x="5" y="5.5" width="3" height="6.5" rx="1" />
          <rect x="10" y="3" width="3" height="9" rx="1" />
          <rect x="15" y="0" width="3" height="12" rx="1" />
        </svg>
        <svg width="27" height="13" viewBox="0 0 27 13" aria-hidden="true">
          <rect x="0.5" y="0.5" width="23" height="12" rx="3.5" fill="none" stroke="currentColor" opacity="0.45" />
          <rect x="2.5" y="2.5" width="15" height="8" rx="2" />
          <rect x="24.5" y="4.5" width="2" height="4" rx="1" opacity="0.45" />
        </svg>
      </span>
    </div>
  );
}

// No zoom: iOS Safari ignores user-scalable=no, so pinch gestures are cancelled here too.
function useNoPinchZoom() {
  useEffect(() => {
    const stop = (e: Event) => e.preventDefault();
    const twoFingers = (e: TouchEvent) => {
      if (e.touches.length > 1 && e.cancelable) e.preventDefault();
    };
    document.addEventListener("gesturestart", stop);
    document.addEventListener("gesturechange", stop);
    document.addEventListener("touchmove", twoFingers, { passive: false });
    return () => {
      document.removeEventListener("gesturestart", stop);
      document.removeEventListener("gesturechange", stop);
      document.removeEventListener("touchmove", twoFingers);
    };
  }, []);
}

export function PhoneFrame({ children }: { children: ReactNode }) {
  useNoPinchZoom();
  return (
    // Empty touchstart listener: lets iOS Safari apply :active, so every tap shows the pressed state.
    <div className="ph-stage" onTouchStart={() => {}}>
      <div className="ph-device">
        <StatusBar />
        <main className="ph-screen">{children}</main>
        <div className="ph-home" aria-hidden="true">
          <span />
        </div>
      </div>
    </div>
  );
}
