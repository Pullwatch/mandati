"use client";
import Link from "next/link";
import { UI, t } from "../lib/text.ts";

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="fallback" role="alert">
      <h1>{t(UI.failed)}</h1>
      <p>{t(UI.crashed)}</p>
      <p lang="en">{UI.crashed.en}</p>
      <button type="button" onClick={reset}>{t(UI.retry)}</button>
      <Link href="/">{t(UI.home)}</Link>
    </main>
  );
}
