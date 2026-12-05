"use client";
import { useState } from "react";
import { revoke } from "../lib/actions.ts";
import type { Session } from "../lib/session.ts";
import { UI, t } from "../lib/text.ts";
import { Failure } from "./ui.tsx";

export function RevokeButton({ session, onDone }: { session: Session; onDone: () => void }) {
  const [step, setStep] = useState<"idle" | "confirm" | "working">("idle");
  const [error, setError] = useState<unknown>(null);

  async function confirm() {
    setStep("working");
    setError(null);
    try {
      await revoke(session);
      onDone();
    } catch (e) {
      setError(e);
    }
    setStep("idle");
  }

  return (
    <div className="revoke">
      {step === "idle" ? (
        <button type="button" className="btn btn-danger" onClick={() => setStep("confirm")}>{t(UI.revoke)}</button>
      ) : (
        <div className="confirm" role="group" aria-label={t(UI.revoke)}>
          <p>{t(UI.revokeAsk)}</p>
          <div className="row">
            <button type="button" className="btn btn-danger-solid" onClick={confirm} disabled={step === "working"}>
              {step === "working" ? t(UI.revoking) : t(UI.revokeYes)}
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setStep("idle")} disabled={step === "working"} autoFocus>{t(UI.cancel)}</button>
          </div>
        </div>
      )}
      <Failure error={error} />
    </div>
  );
}
