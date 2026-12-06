"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { api, isDown } from "../lib/actions.ts";
import { DEMO } from "../lib/demoText.ts";
import { PROOF } from "../lib/proofText.ts";
import { UI, t } from "../lib/text.ts";
import { VS } from "../lib/versus/text.ts";
import { usePoll, useSession } from "./hooks.ts";
import { HOSTED_TEXT } from "../lib/hostedDemo.ts";
import { HOSTED_DEMO } from "../lib/hostedRoutes.ts";
import { DemoBadge } from "./HostedDemo.tsx";
import { StackBanner } from "./StackBanner.tsx";
import { Notice } from "./ui.tsx";

const TABS = [
  { href: "/", label: UI.navMandate, icon: "M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h5" },
  { href: "/shop", label: UI.navShop, icon: "M4 8h16l-1.5 12h-13zM9 8V6a3 3 0 0 1 6 0v2" },
  { href: "/orders", label: UI.navOrders, icon: "M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6" },
  { href: "/proof", label: PROOF.nav, icon: "M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6zM8.5 12l2.5 2.5 4.5-5" },
];

/** Only in the desktop rail; on phones these stay in the small links under the brand. */
const RAIL_ONLY = [
  { href: "/attack-lab", label: DEMO.lab, icon: "M12 3v4M12 17v4M3 12h4M17 12h4M12 6.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM12 11v2" },
  { href: "/demo", label: DEMO.link, icon: "M4 5h16v11H4zM8 20h8M12 16v4M10.5 8.5v4l3.5-2z" },
];

const MORE = [
  { href: "/versus", label: VS.short, aria: VS.link, inRail: false },
  { href: "/demo", label: DEMO.link, aria: DEMO.link, inRail: true },
  { href: "/attack-lab", label: DEMO.attacks, aria: DEMO.lab, inRail: true },
];

const up = async () => {
  try {
    await api.health("gateway");
    return true;
  } catch (e) {
    if (isDown(e)) return false;
    return true; // it answered: not down, the screens report the error
  }
};

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const session = useSession();
  const gateway = usePoll(HOSTED_DEMO ? null : "gateway-health", up, 8000);

  let banner: ReactNode = null;
  // Hosted demo: the Demo data badge says it all; there is no Gateway to lose or come back.
  if (HOSTED_DEMO) banner = path === "/attack-lab" || path === "/versus" ? <Notice tone="wait">{t(HOSTED_TEXT.recordedNote)}</Notice> : null;
  else if (session?.source === "mock") {
    banner = <Notice tone="wait" title={t(UI.mockTitle)}>{t(UI.mockMandate)} {gateway.data ? t(UI.retryNewLive) : null}</Notice>;
  } else if (gateway.data === false) {
    banner = session
      ? <Notice tone="no">{t(UI.gatewayLost)}</Notice>
      : <Notice tone="wait" title={t(UI.mockTitle)}>{t(UI.mockGatewayDown)}</Notice>;
  }

  return (
    <div className="wallet">
      <a className="skip" href="#main">{t(UI.skip)}</a>
      <header className="top">
        <div className="topbar-status"><StackBanner placement="bar" /><DemoBadge /></div>
        <Link href="/" className="brand">
          <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19V6l7 7 7-7v13" /></svg>
          <span>{t(UI.appName)}</span>
        </Link>
        <nav className="extra" aria-label={t(DEMO.link)}>
          {HOSTED_DEMO ? <Link href="/control/phone" className="phone-view">{t(HOSTED_TEXT.phoneView)}</Link> : null}
          {MORE.filter((m) => !(HOSTED_DEMO && m.href === "/demo")).map((m) => (
            <Link key={m.href} href={m.href} className={m.inRail ? "in-rail" : undefined} aria-current={path === m.href ? "page" : undefined} aria-label={t(m.aria)}>{t(m.label)}</Link>
          ))}
        </nav>
        <nav aria-label={t(UI.appName)} className="tabs">
          {TABS.map((tab) => (
            <Link key={tab.href} href={tab.href} aria-current={path === tab.href ? "page" : undefined}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d={tab.icon} /></svg>
              <span>{t(tab.label)}</span>
            </Link>
          ))}
          {RAIL_ONLY.filter((tab) => !(HOSTED_DEMO && tab.href === "/demo")).map((tab) => (
            <Link key={tab.href} href={tab.href} className="rail-only" aria-current={path === tab.href ? "page" : undefined}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d={tab.icon} /></svg>
              <span>{t(tab.label)}</span>
            </Link>
          ))}
        </nav>
      </header>
      <main id="main">
        {banner}
        {children}
      </main>
    </div>
  );
}
