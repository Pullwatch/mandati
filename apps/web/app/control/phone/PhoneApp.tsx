"use client";
// Screen state for the phone. Tabs and opened items are browser history entries, so the phone's own
// back gesture works too. URL: ?tab=<tab> or ?feature=<id>, plus ?mandate=<id> when given.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "../../../lib/api.ts";
import { DEMO_MANDATE_ID, installHostedDemoFetch } from "../../../lib/hostedDemo.ts";
import { HOSTED_DEMO } from "../../../lib/hostedRoutes.ts";
import { getSession, subscribeSession } from "../../../lib/session.ts";
import { ApprovalsScreen } from "./ApprovalsScreen.tsx";
import { HomeScreen } from "./HomeScreen.tsx";
import { ListScreen } from "./ListScreen.tsx";
import { MandateScreen } from "./MandateScreen.tsx";
import { PaymentsScreen } from "./PaymentsScreen.tsx";
import { TabBar } from "./TabBar.tsx";
import { UnderDevelopment } from "./UnderDevelopment.tsx";
import type { WalletState } from "./WalletCard.tsx";
import { isFeatureId, isReady } from "./features.ts";
import type { FeatureId } from "./features.ts";
import { isNotFound, loadPayments, loadWallet, maskId } from "./live.ts";
import { MandateChooser, MandateNotFound } from "./MandateChooser.tsx";
import type { ChooseOutcome } from "./MandateChooser.tsx";
import { initialMandate, isMandateId, readStored, writeStored } from "./mandateChoice.ts";
import type { Load, PaymentRow, WalletModel } from "./live.ts";
import { HOME, MORE_ITEMS, backOf, featureOnScreen, isTabId, openFrom, sameView, searchFor } from "./nav.ts";
import type { TabId, View } from "./nav.ts";
import { useLoad } from "./useLoad.ts";
import { BackBar } from "./states.tsx";
import { PullIndicator, usePullToRefresh } from "./PullToRefresh.tsx";
import { AuditScreen } from "./AuditScreen.tsx";
import { VaultScreen } from "./VaultScreen.tsx";
import { DemoPanelScreen } from "./DemoPanelScreen.tsx";
import { RevokeScreen } from "./RevokeScreen.tsx";
import { loadHealth } from "./demoPanel.ts";
import type { HealthRow } from "./demoPanel.ts";
import { revokeMandate } from "./revoke.ts";
import type { RevokeResult } from "./revoke.ts";
import { loadAudit, verifyAudit } from "./audit.ts";
import type { AuditModel, VerifyResult } from "./audit.ts";
import { loadVault } from "./vault.ts";
import type { VaultModel } from "./vault.ts";
import { usePoll } from "./usePoll.ts";
import type { Polled } from "./usePoll.ts";
import { loadApprovals } from "./approvals.ts";
import { ShopScreen } from "./ShopScreen.tsx";
import type { ShopRunState } from "./ShopScreen.tsx";
import { SHOP_POLL_MS, shopRunLoader, startShopRun } from "./shop.ts";
import type { ShopRun, StartResult } from "./shop.ts";
import { AttackLabScreen } from "./AttackLabScreen.tsx";
import type { ApprovalItem } from "./approvals.ts";

// Hosted demo: /api/* is answered from recorded demo data in this browser (no services exist).
installHostedDemoFetch();
const client = createClient();
const APPROVALS_POLL_MS = 4_000;

type Entry = { ph: true; view: View; prev: View | null };

function readEntry(state: unknown): Entry | null {
  const s = state as Partial<Entry> | null;
  if (!s?.ph || !s.view || !isTabId(s.view.tab)) return null;
  if (s.view.feature !== null && !isFeatureId(s.view.feature)) return null;
  return s as Entry;
}

/** The live mandate the wallet app signed in this browser (read only), offered as a choice. */
function walletAppMandate(): string | null {
  const s = getSession();
  return s?.source === "live" && isMandateId(s.signed.mandate.id) ? s.signed.mandate.id : null;
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// Screens that show one mandate's data.
const NEEDS_MANDATE: readonly FeatureId[] = ["mandate", "payments", "approvals", "vault", "audit", "revoke", "shop"];

export function PhoneApp({ initialView, mandateParam, demoMandateId = null }: { initialView: View; mandateParam?: string; demoMandateId?: string | null }) {
  const [view, setView] = useState<View>(initialView);
  const scroller = useRef<HTMLDivElement>(null);

  // undefined until this browser's choice has been read (after mount), so the server render shows "loading".
  const [mandateId, setMandateId] = useState<string | null | undefined>(undefined);
  const [paramError, setParamError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [skipped, setSkipped] = useState(false);
  const [walletAppId, setWalletAppId] = useState<string | null>(null);

  useEffect(() => {
    if (HOSTED_DEMO) {
      setMandateId(DEMO_MANDATE_ID);
      return;
    }
    const init = initialMandate(mandateParam, readStored(storage()));
    if (init.source === "url" && init.id) writeStored(storage(), init.id);
    setMandateId(init.id);
    setParamError(init.paramError);
    // The choice is remembered now; take ?mandate= out of the address bar.
    if (mandateParam !== undefined) {
      const q = new URLSearchParams(window.location.search);
      q.delete("mandate");
      const rest = q.toString();
      window.history.replaceState(window.history.state, "", window.location.pathname + (rest ? `?${rest}` : ""));
    }
    const readWalletApp = () => setWalletAppId(walletAppMandate());
    readWalletApp();
    return subscribeSession(readWalletApp);
    // Only on first load: later changes come from the chooser.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Check the id with the Gateway, then keep it. Unknown ids (404) are refused; if the Gateway is down the id is kept anyway. */
  const choose = useCallback(async (id: string): Promise<ChooseOutcome> => {
    try {
      await client.getMandate(id);
    } catch (e) {
      if (isNotFound(e)) return { ok: false, message: "The Gateway does not know this mandate id." };
    }
    writeStored(storage(), id);
    setMandateId(id);
    setParamError(null);
    setChoosing(false);
    setSkipped(false);
    return { ok: true };
  }, []);

  const [wallet, retryWallet] = useLoad<WalletModel>(
    isReady("mandate") && mandateId ? mandateId : null,
    () => loadWallet(client, mandateId as string),
  );
  // Screens with live data reload each time they are opened (the key includes a visit counter).
  const onScreen = featureOnScreen(view);
  const [visit, setVisit] = useState(0);
  useEffect(() => {
    if (onScreen) setVisit((v) => v + 1);
  }, [onScreen]);
  const keyFor = (f: FeatureId) => (isReady(f) && mandateId && onScreen === f ? `${mandateId}#${f}#${visit}` : null);
  const [payments, retryPayments] = useLoad<PaymentRow[]>(keyFor("payments"), () => loadPayments(client, mandateId as string));
  const [vault, retryVault] = useLoad<VaultModel>(keyFor("vault"), () => loadVault(client, mandateId as string));
  const [audit, retryAudit] = useLoad<AuditModel>(keyFor("audit"), () => loadAudit(client, mandateId as string));
  // The demo panel needs no mandate: it checks the services.
  const [health, retryHealth] = useLoad<HealthRow[]>(isReady("demoPanel") && onScreen === "demoPanel" ? `health#${visit}` : null, () => loadHealth(client));
  const revoke = async (): Promise<RevokeResult> => {
    const rails = wallet?.state === "ok" ? wallet.data.rails : undefined;
    const r = await revokeMandate(client, mandateId as string, { rails });
    retryWallet(); // the wallet card and this screen show the new status
    return r;
  };

  // Approvals poll while the tab is open, so a decision made in Telegram shows up here.
  const onApprovals = onScreen === "approvals";
  const [approvals, refreshApprovals] = usePoll<ApprovalItem[]>(
    isReady("approvals") && mandateId && onApprovals ? mandateId : null,
    () => loadApprovals(client, mandateId as string),
    APPROVALS_POLL_MS,
  );

  // Shop: the last run started from this phone, polled while the Shop screen is open until it is done.
  const [shopRun, setShopRun] = useState<{ mandateId: string; runId: string; request: string } | null>(null);
  const shopRunId = shopRun?.runId ?? null;
  const shopLoader = useMemo(() => (shopRunId ? shopRunLoader(client, shopRunId) : null), [shopRunId]);
  const shopKey = isReady("shop") && shopRun && shopRun.mandateId === mandateId && onScreen === "shop" ? shopRun.runId : null;
  const [shopPolled, refreshShop] = usePoll<ShopRun>(shopKey, () => shopLoader!(), SHOP_POLL_MS);
  const startShop = async (request: string): Promise<StartResult> => {
    const r = await startShopRun(client, mandateId as string, request);
    if (r.ok) setShopRun({ mandateId: mandateId as string, runId: r.runId, request: request.trim() });
    return r;
  };
  const shopState: ShopRunState = shopRun && shopRun.mandateId === mandateId ? { request: shopRun.request, polled: shopPolled } : null;

  const urlFor = useCallback(
    (v: View) => {
      return window.location.pathname + searchFor(v);
    },
    [],
  );

  useEffect(() => {
    window.history.replaceState({ ph: true, view: initialView, prev: null } satisfies Entry, "");
    const onPop = (e: PopStateEvent) => setView(readEntry(e.state)?.view ?? HOME);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [initialView]);

  useEffect(() => {
    scroller.current?.scrollTo(0, 0);
  }, [view]);

  const go = useCallback(
    (next: View) => {
      if (sameView(next, view)) return;
      window.history.pushState({ ph: true, view: next, prev: view } satisfies Entry, "", urlFor(next));
      setView(next);
    },
    [view, urlFor],
  );

  const back = useCallback(() => {
    const target = backOf(view);
    const entry = readEntry(window.history.state);
    // If the previous history entry is where Back leads, step back in history; otherwise replace.
    if (entry?.prev && sameView(entry.prev, target)) {
      window.history.back();
      return;
    }
    window.history.replaceState({ ph: true, view: target, prev: null } satisfies Entry, "", urlFor(target));
    setView(target);
  }, [view, urlFor]);

  const walletState: WalletState = !isReady("mandate")
    ? { kind: "demo", note: "" }
    : mandateId === undefined
      ? { kind: "live", load: { state: "loading" } }
      : mandateId === null
        ? { kind: "demo", note: "No mandate connected. Switch mandate under More." }
        : { kind: "live", load: wallet ?? { state: "loading" } };

  // Pull down on Home: re-read the wallet (and which mandate this browser has).
  const onHome = view.tab === "home" && view.feature === null;
  const pull = usePullToRefresh(scroller, onHome, retryWallet);
  const notFoundId = mandateId && wallet?.state === "error" && wallet.notFound ? mandateId : null;

  // First run (nothing chosen yet) and "Switch mandate" take the whole screen.
  if ((mandateId === null && !skipped) || choosing) {
    return (
      <div className="ph-app">
        <div className="ph-scroll">
          <MandateChooser
            current={mandateId ?? null}
            demoId={demoMandateId}
            walletId={walletAppId}
            initialError={choosing ? null : paramError}
            onChoose={choose}
            onCancel={choosing ? () => setChoosing(false) : undefined}
            onSkip={choosing ? undefined : () => setSkipped(true)}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="ph-app">
      <div className="ph-scroll" ref={scroller}>
        {onHome ? <PullIndicator state={pull} /> : null}
        <Screen
          view={view}
          wallet={walletState}
          mandateLoad={mandateId === undefined ? { state: "loading" } : wallet}
          payments={mandateId === undefined ? { state: "loading" } : payments}
          approvals={mandateId === undefined ? { load: { state: "loading" }, stale: null, refreshing: true } : approvals}
          onRefreshApprovals={refreshApprovals}
          vault={mandateId === undefined ? { state: "loading" } : vault}
          audit={mandateId === undefined ? { state: "loading" } : audit}
          onRetryVault={retryVault}
          onRetryAudit={retryAudit}
          onVerifyAudit={(entries) => verifyAudit(client, mandateId as string, entries)}
          health={health ?? { state: "loading" }}
          onRefreshHealth={retryHealth}
          onRevoke={revoke}
          shop={shopState}
          onStartShop={startShop}
          onRefreshShop={refreshShop}
          notFoundId={notFoundId}
          mandateId={mandateId ?? null}
          onChangeMandate={() => setChoosing(true)}
          onOpen={(f) => go(openFrom(view.tab, f))}
          onBack={back}
          onRetryWallet={retryWallet}
          onRetryPayments={retryPayments}
        />
      </div>
      <TabBar active={view.tab} onSelect={(tab: TabId) => go({ tab, feature: null })} />
    </div>
  );
}

function Screen(p: {
  view: View;
  wallet: WalletState;
  mandateLoad: Load<WalletModel> | null;
  payments: Load<PaymentRow[]> | null;
  approvals: Polled<ApprovalItem[]> | null;
  onRefreshApprovals: () => void;
  vault: Load<VaultModel> | null;
  audit: Load<AuditModel> | null;
  onRetryVault: () => void;
  onRetryAudit: () => void;
  onVerifyAudit: (entries: AuditModel["entries"]) => Promise<VerifyResult>;
  health: Load<HealthRow[]>;
  onRefreshHealth: () => void;
  onRevoke: () => Promise<RevokeResult>;
  shop: ShopRunState;
  onStartShop: (request: string) => Promise<StartResult>;
  onRefreshShop: () => void;
  notFoundId: string | null;
  mandateId: string | null;
  onChangeMandate: () => void;
  onOpen: (f: FeatureId) => void;
  onBack: () => void;
  onRetryWallet: () => void;
  onRetryPayments: () => void;
}) {
  const feature = featureOnScreen(p.view);
  if (feature && p.notFoundId && NEEDS_MANDATE.includes(feature)) {
    return (
      <section className="ph-page" aria-label="Mandate not found">
        {p.view.feature ? <BackBar onBack={p.onBack} /> : <div className="ph-chooser-top" />}
        <MandateNotFound id={p.notFoundId} onChange={p.onChangeMandate} />
      </section>
    );
  }
  if (feature === "mandate" && isReady("mandate")) return <MandateScreen load={p.mandateLoad} onBack={p.onBack} onRetry={p.onRetryWallet} />;
  if (feature === "payments" && isReady("payments")) return <PaymentsScreen load={p.payments} onRetry={p.onRetryPayments} />;
  if (feature === "approvals" && isReady("approvals")) return <ApprovalsScreen polled={p.approvals} onRefresh={p.onRefreshApprovals} />;
  if (feature === "vault" && isReady("vault")) return <VaultScreen load={p.vault} onBack={p.onBack} onRetry={p.onRetryVault} />;
  if (feature === "audit" && isReady("audit")) {
    return <AuditScreen load={p.audit} onBack={p.onBack} onRetry={p.onRetryAudit} onVerify={p.onVerifyAudit} />;
  }
  if (feature === "demoPanel" && isReady("demoPanel")) return <DemoPanelScreen load={p.health} onBack={p.onBack} onRefresh={p.onRefreshHealth} />;
  if (feature === "revoke" && isReady("revoke")) {
    return <RevokeScreen load={p.mandateLoad} onBack={p.onBack} onRetry={p.onRetryWallet} onRevoke={p.onRevoke} />;
  }
  if (feature === "shop" && isReady("shop")) {
    const inactive = p.mandateLoad?.state === "ok" && p.mandateLoad.data.status !== "active";
    return <ShopScreen mandateId={p.mandateId} inactive={inactive} run={p.shop} onStart={p.onStartShop} onRefresh={p.onRefreshShop} onBack={p.onBack} />;
  }
  if (feature === "attackLab" && isReady("attackLab")) return <AttackLabScreen onBack={p.onBack} />;
  if (feature) return <UnderDevelopment feature={feature} onBack={p.onBack} />;
  if (p.view.tab === "more") {
    const switchRow = { id: "switch", label: "Switch mandate", note: p.mandateId ? `now ${maskId(p.mandateId)}` : "none connected", icon: "switch" as const, onPress: p.onChangeMandate };
    return <ListScreen title="More" items={MORE_ITEMS} onOpen={p.onOpen} actions={HOSTED_DEMO ? [] : [switchRow]} />;
  }
  return <HomeScreen wallet={p.wallet} notFoundId={p.notFoundId} onChangeMandate={p.onChangeMandate} onOpen={p.onOpen} onRetryWallet={p.onRetryWallet} />;
}
