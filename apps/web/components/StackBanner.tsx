"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { installHostedDemoFetch } from "../lib/hostedDemo.ts";
import { HOSTED_DEMO } from "../lib/hostedRoutes.ts";
import { PART_NAME, STATE_NAME, STATUS_TEXT, StackStatus } from "../lib/status.ts";
import { t } from "../lib/text.ts";
import { usePoll } from "./hooks.ts";

async function load(): Promise<StackStatus> {
  const res = await fetch("/api/status", { cache: "no-store" });
  return StackStatus.parse(await res.json());
}

// Hosted demo: answer /api/* from recorded data before any page asks. No-op without the flag.
installHostedDemoFetch();

/** Pages wrapped in the Shell: there the Shell shows the status in its top bar instead. */
const SHELL_PATHS = new Set(["/", "/shop", "/orders", "/proof", "/attack-lab", "/demo", "/versus"]);

/**
 * On every page: which services are real, mock or down, read live. Also registers the service worker.
 * placement "page" (root layout) steps aside on Shell pages; "bar" is the copy inside the Shell's top bar.
 */
export function StackBanner({ placement = "page" }: { placement?: "page" | "bar" }) {
  const path = usePathname();
  // Hosted demo: there are no services to report on (the phone screens label their own data).
  const hidden = HOSTED_DEMO || (placement === "page" && SHELL_PATHS.has(path));
  const status = usePoll(hidden ? null : "stack-status", load, 10_000);

  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js");
  }, []);

  if (hidden) return null;
  // A failed refresh hides the old chips: stale "real" labels would claim more than we know.
  if (status.error) return <aside className="stackbar stackbar-note" role="status">{t(STATUS_TEXT.unknown)}</aside>;
  if (!status.data) return <aside className="stackbar stackbar-note" role="status">{t(STATUS_TEXT.checking)}</aside>;

  return (
    <aside className="stackbar" aria-label={`${t(STATUS_TEXT.title)} · ${STATUS_TEXT.title.en}`}>
      <details>
        <summary>
          <b>{t(STATUS_TEXT.title)}</b>
          {status.data.parts.map((p) => (
            <span key={p.id} className={`part part-${p.state}`}>
              {t(PART_NAME[p.id])} <em lang="en">{STATE_NAME[p.state].en}</em>
            </span>
          ))}
        </summary>
        <ul>
          {status.data.parts.map((p) => (
            <li key={p.id}>
              <b>{t(PART_NAME[p.id])}: {t(STATE_NAME[p.state])}</b> {t(p.note)} <span lang="en">({p.note.en})</span>
            </li>
          ))}
        </ul>
      </details>
    </aside>
  );
}
