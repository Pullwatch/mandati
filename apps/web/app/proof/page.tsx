"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { MandateId, formatGel } from "@mandati/shared";
import { api } from "../../lib/actions.ts";
import { explorerUrl, loadEvidence, matches, mockEvidence, vaultChecks, verifyAudit } from "../../lib/proof.ts";
import type { AuditProof, Evidence, Match, OrderEvidence, Source } from "../../lib/proof.ts";
import { MATCH, PROOF, VAULT_GAP } from "../../lib/proofText.ts";
import { ORDER_STATUS, REASON, UI, formatWhen, shopName, t } from "../../lib/text.ts";
import { usePoll, useSession } from "../../components/hooks.ts";
import { Chip, Failure, Loading, Notice } from "../../components/ui.tsx";

export default function ProofPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Proof />
    </Suspense>
  );
}

function Proof() {
  const session = useSession();
  const router = useRouter();
  const asked = useSearchParams().get("mandate");
  const own = session?.signed.mandate.id ?? null;
  const id = asked ?? own;
  const [typed, setTyped] = useState<string | null>(null);
  const [bad, setBad] = useState(false);

  function open(e: FormEvent) {
    e.preventDefault();
    const value = (typed ?? id ?? "").trim();
    if (!MandateId.safeParse(value).success) return setBad(true);
    setBad(false);
    setTyped(null);
    router.replace(`/proof?mandate=${encodeURIComponent(value)}`);
  }

  if (session === undefined) return <Loading />;
  const mock = session && session.source === "mock" && session.signed.mandate.id === id ? session : null;

  return (
    <div className="proof">
      <header className="proof-head">
        <h1>{t(PROOF.heading)}</h1>
        <p className="lead">{t(PROOF.lead)}</p>
        <form className="proof-pick" onSubmit={open}>
          <label className="field">
            <span>{t(PROOF.mandateId)}</span>
            <input value={typed ?? id ?? ""} placeholder="mnd_…" spellCheck={false} autoCapitalize="off" onChange={(e) => setTyped(e.target.value)} />
          </label>
          <button type="submit" className="btn btn-quiet">{t(PROOF.show)}</button>
        </form>
        {bad ? <Notice tone="no">{t(PROOF.badId)}</Notice> : null}
        <dl className="tag-key">
          <div><dt><Tag source="chain" /></dt><dd>{t(PROOF.chainTag)}</dd></div>
          <div><dt><Tag source="local" /></dt><dd>{t(PROOF.localTag)}</dd></div>
        </dl>
      </header>
      {id ? (
        <Chain key={`${id}:${mock ? "mock" : "live"}`} id={id} load={() => (mock ? mockEvidence(mock.signed) : loadEvidence(api, id))} />
      ) : (
        <div className="empty">
          <p>{t(PROOF.noMandate)}</p>
          <Link href="/" className="btn btn-primary">{t(UI.makeMandate)}</Link>
        </div>
      )}
    </div>
  );
}

function Chain({ id, load }: { id: string; load: () => Promise<Evidence> }) {
  // Read once, and again on request: the vault read costs several devnet RPC calls.
  const evidence = usePoll(`proof:${id}`, load, null);
  const e = evidence.data;
  const again = <button type="button" className="btn btn-quiet" onClick={evidence.refresh}>{t(PROOF.refresh)}</button>;

  if (!e) {
    return evidence.error ? (
      <div className="stack">
        <Failure error={evidence.error} />
        {again}
      </div>
    ) : <Loading />;
  }
  return (
    <div className="stack">
      <Failure error={evidence.error} />
      {e.mock ? <Notice tone="wait" title={t(UI.mockTitle)}>{t(PROOF.mockBody)}</Notice> : null}
      <div className="row between">
        <p className="muted small">{t(PROOF.readAt)} {formatWhen(e.readAt)}</p>
        {again}
      </div>
      <ol className="links">
        <SignatureStep e={e} />
        <HashStep e={e} />
        <DecisionStep e={e} />
        <VaultStep e={e} />
        <ReceiptStep e={e} />
        <AuditStep key={e.readAt} e={e} />
      </ol>
    </div>
  );
}

// ---------- building blocks ----------

function Tag({ source }: { source: Source }) {
  return <span className={`tag tag-${source}`} lang="en">{source === "chain" ? "ON-CHAIN VERIFIABLE" : "LOCAL"}</span>;
}

type FieldProps = { label: string; source: Source; children: ReactNode; mono?: boolean; href?: string | null; match?: Match };

function Field({ label, source, children, mono, href, match }: FieldProps) {
  return (
    <div className="ev">
      <dt><span>{label}</span><Tag source={source} /></dt>
      <dd className={mono ? "mono" : undefined}>
        {children}
        {match ? <b className={`match match-${match}`}>{t(MATCH[match])}</b> : null}
        {href ? <a className="ext" href={href} target="_blank" rel="noreferrer">{t(PROOF.explorer)}</a> : null}
      </dd>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="sheet link">
      <h2><span className="link-no" aria-hidden="true">{n}</span>{title}</h2>
      {children}
    </li>
  );
}

function Unavailable({ children }: { children: ReactNode }) {
  return (
    <div className="gap" role="status">
      <strong>{t(PROOF.unavailable)}</strong>
      {children}
    </div>
  );
}

const reasonText = (code: string) => (Object.hasOwn(REASON, code) ? t(REASON[code as keyof typeof REASON]) : code);

const TONE: Record<string, "ok" | "wait" | "no" | "idle"> = { ALLOW: "ok", STEP_UP: "wait", BLOCK: "no" };

// ---------- the chain ----------

function SignatureStep({ e }: { e: Evidence }) {
  const { mandate: m, signature } = e.signed;
  return (
    <Step n={1} title={t(PROOF.step1)}>
      <p className={`check check-${e.signatureOk === null ? "unknown" : e.signatureOk ? "match" : "mismatch"}`}>
        {t(e.signatureOk === null ? PROOF.sigUnknown : e.signatureOk ? PROOF.sigOk : PROOF.sigBad)}
        <span className="small">{t(PROOF.sigCheck)}</span>
      </p>
      <dl>
        <Field label={t(PROOF.principal)} source="local">{m.principal.displayName}</Field>
        <Field label={t(PROOF.budget)} source="local">{formatGel(m.budgetTetri)}</Field>
        <Field label={t(PROOF.threshold)} source="local">{formatGel(m.stepUpAboveTetri)}</Field>
        <Field label={t(PROOF.expires)} source="local">{formatWhen(m.expiresAt)}</Field>
        {e.view ? <Field label={t(PROOF.status)} source="local">{t(e.view.status === "active" ? UI.active : e.view.status === "revoked" ? UI.revoked : UI.expired)}</Field> : null}
        <Field label={t(PROOF.publicKey)} source="local" mono>{signature.publicKey}</Field>
        <Field label={t(PROOF.signature)} source="local" mono>{signature.value}</Field>
      </dl>
    </Step>
  );
}

function HashStep({ e }: { e: Evidence }) {
  return (
    <Step n={2} title={t(PROOF.step2)}>
      <dl>
        <Field label={t(PROOF.hashHere)} source="local" mono>{e.hash}</Field>
        <Field label={t(PROOF.hashAudit)} source="local" mono match={matches(e.hash, e.registeredHash)}>{e.registeredHash ?? t(PROOF.unavailable)}</Field>
        {e.vault.state === "read" ? (
          <Field label={t(PROOF.hashVault)} source="chain" mono match={matches(e.hash, e.vault.vault.mandateHash)} href={explorerOn(e, "address", e.vault.vault.vault)}>
            {e.vault.vault.mandateHash}
          </Field>
        ) : (
          <Field label={t(PROOF.hashVault)} source="local">{t(PROOF.unavailable)}</Field>
        )}
      </dl>
    </Step>
  );
}

function explorerOn(e: Evidence, kind: "tx" | "address", id: string): string | null {
  return e.vault.state === "read" && e.vault.cluster === "devnet" ? explorerUrl(kind, id) : null;
}

function DecisionStep({ e }: { e: Evidence }) {
  return (
    <Step n={3} title={t(PROOF.step3)}>
      {e.orders === null ? <Unavailable><p>{t(e.mock ? PROOF.mockBody : PROOF.ordersUnread)}</p></Unavailable> : null}
      {e.orders?.length === 0 ? <p className="muted">{t(PROOF.noOrders)}</p> : null}
      {e.orders?.map((p) => <DecisionCard key={p.order.id} p={p} />)}
    </Step>
  );
}

function OrderHead({ p, chip }: { p: OrderEvidence; chip: ReactNode }) {
  return (
    <header>
      <h3>{shopName(p.order.merchantId)} · {formatGel(p.order.amountTetri)}</h3>
      {chip}
    </header>
  );
}

function DecisionCard({ p }: { p: OrderEvidence }) {
  return (
    <article className="entry">
      <OrderHead p={p} chip={<Tag source="local" />} />
      <p className="mono muted">{p.order.id}</p>
      {p.decisions.length ? (
        <ul className="decisions">
          {p.decisions.map((d, i) => (
            <li key={i}>
              <Chip tone={TONE[d.decision] ?? "idle"}>{d.decision}</Chip>
              {d.afterApproval ? <span className="muted small">{t(PROOF.afterApproval)}</span> : null}
              {d.reasons.map((r) => <span key={r} className="reason"><code>{r}</code> {reasonText(r)}</span>)}
            </li>
          ))}
        </ul>
      ) : <p className="muted small">{t(PROOF.logUnread)}</p>}
      {p.approval ? (
        <p className="small">
          {t(PROOF.approvalBy)}: <b>{t(p.approval.status === "approved" ? PROOF.approved : p.approval.status === "denied" ? PROOF.denied : PROOF.approvalExpired)}</b> <span className="mono">{p.approval.decidedBy}</span>
        </p>
      ) : null}
    </article>
  );
}

function VaultStep({ e }: { e: Evidence }) {
  if (e.vault.state !== "read") {
    return (
      <Step n={4} title={t(PROOF.step4)}>
        <Unavailable>
          <p>{t(VAULT_GAP[e.vault.why])}</p>
          {e.vault.detail ? <p className="mono small" lang="en">{e.vault.detail}</p> : null}
        </Unavailable>
      </Step>
    );
  }
  const v = e.vault.vault;
  const checks = Object.fromEntries(vaultChecks(e.signed, e.hash, v).map((c) => [c.field, c.result]));
  const address = (id: string) => ({ source: "chain" as const, mono: true, href: explorerOn(e, "address", id) });
  return (
    <Step n={4} title={t(PROOF.step4)}>
      {v.revoked ? <Notice tone="no">{t(PROOF.revokedNote)}</Notice> : null}
      <dl>
        <Field label={t(PROOF.total)} source="chain" match={checks.budget}>{formatGel(v.budgetTetri)}</Field>
        <Field label={t(PROOF.spent)} source="chain">{formatGel(v.spentTetri)}</Field>
        <Field label={t(PROOF.remaining)} source="chain">{formatGel(v.remainingTetri)}</Field>
        <Field label={t(PROOF.balance)} source="chain">{v.vaultBalanceTetri === null ? t(PROOF.unavailable) : formatGel(v.vaultBalanceTetri)}</Field>
        <Field label={t(PROOF.threshold)} source="chain" match={checks.stepUp}>{formatGel(v.stepUpAboveTetri)}</Field>
        <Field label={t(PROOF.expires)} source="chain" match={checks.expiry}>{formatWhen(v.expiresAt)}</Field>
        {v.expired ? <Field label={t(PROOF.status)} source="local">{t(PROOF.expiredNow)}</Field> : null}
        <Field label={t(PROOF.revoked)} source="chain">{t(v.revoked ? PROOF.yes : PROOF.no)}</Field>
        <Field label={t(PROOF.merchants)} source="chain">
          <span>{v.merchants.map(shopName).join(", ")}</span>
          <span className="muted small">{t(PROOF.merchantsNote)}</span>
        </Field>
        <Field label={t(PROOF.vault)} {...address(v.vault)}>{v.vault}</Field>
        <Field label={t(PROOF.owner)} {...address(v.owner)}>{v.owner}</Field>
        <Field label={t(PROOF.agent)} {...address(v.agent)}>{v.agent}</Field>
        <Field label={t(PROOF.approver)} {...address(v.approver)}>{v.approver}</Field>
        <Field label={t(PROOF.mint)} {...address(v.mint)}>{v.mint}</Field>
        <Field label={t(PROOF.vaultToken)} {...address(v.vaultToken)}>{v.vaultToken}</Field>
        <Field label={t(PROOF.program)} {...address(v.programId)}>{v.programId}</Field>
      </dl>
    </Step>
  );
}

function ReceiptStep({ e }: { e: Evidence }) {
  const paid = e.orders?.filter((p) => p.order.railRef || p.railFailure || p.chain?.state === "matches") ?? [];
  const known = new Set(e.orders?.map((p) => p.order.id));
  const receipts = e.vault.state === "read" ? e.vault.vault.receipts : null;
  const others = e.orders && receipts ? receipts.filter((r) => !known.has(r.orderId)) : [];
  return (
    <Step n={5} title={t(PROOF.step5)}>
      {e.orders === null ? <Unavailable><p>{t(e.mock ? PROOF.mockBody : PROOF.ordersUnread)}</p></Unavailable> : null}
      {e.orders && !paid.length && !others.length ? <p className="muted">{t(PROOF.noReceipts)}</p> : null}
      {e.vault.state === "read" && receipts === null ? <Notice tone="wait">{t(PROOF.receiptsUnlisted)}</Notice> : null}
      {paid.map((p) => <ReceiptCard key={p.order.id} p={p} e={e} />)}
      {others.length ? (
        <>
          <h3>{t(PROOF.otherReceipts)}</h3>
          {others.map((r) => (
            <article key={r.receipt} className="entry">
              <dl>
                <Field label={shopName(r.merchant)} source="chain">{formatGel(r.amountTetri)} · <span className="mono">{r.orderId}</span></Field>
                <Field label={t(r.signature ? PROOF.tx : PROOF.receiptAccount)} source="chain" mono href={explorerOn(e, r.signature ? "tx" : "address", r.signature ?? r.receipt)}>{r.signature ?? r.receipt}</Field>
              </dl>
            </article>
          ))}
        </>
      ) : null}
    </Step>
  );
}

function ReceiptCard({ p, e }: { p: OrderEvidence; e: Evidence }) {
  const status = ORDER_STATUS[p.order.status];
  const receipt = p.chain && "receipt" in p.chain ? p.chain.receipt : null;
  const signature = p.order.rail === "solana" ? (p.order.railRef ?? receipt?.signature ?? null) : null;
  return (
    <article className="entry">
      <OrderHead p={p} chip={<Chip tone={status.tone}>{t(status)}</Chip>} />
      <p className="mono muted">{p.order.id}</p>
      <dl>
        {p.order.rail === "tbc" && p.order.railRef ? (
          <>
            <Field label={t(PROOF.bankHold)} source="local" mono>{p.order.railRef}</Field>
            <Field label={t(PROOF.holdStatus)} source="local">{p.holdStatus ?? t(PROOF.unavailable)}</Field>
          </>
        ) : null}
        {signature ? <Field label={t(PROOF.tx)} source="chain" mono href={p.txUrl ?? explorerOn(e, "tx", signature)}>{signature}</Field> : null}
        {receipt ? (
          <>
            <Field label={t(PROOF.receiptAccount)} source="chain" mono href={explorerOn(e, "address", receipt.receipt)}>{receipt.receipt}</Field>
            <Field label={t(PROOF.coSigned)} source="chain">{t(receipt.approved ? PROOF.yes : PROOF.no)}</Field>
          </>
        ) : null}
        {p.railFailure ? (
          <Field label={t(PROOF.refusedBy)} source="local" mono>
            {p.programError ? <b>{p.programError}</b> : null}
            <span lang="en">{p.railFailure.slice(0, 300)}</span>
          </Field>
        ) : null}
      </dl>
      {p.chain ? <ChainLine chain={p.chain} /> : null}
    </article>
  );
}

function ChainLine({ chain }: { chain: NonNullable<OrderEvidence["chain"]> }) {
  const [tone, text] =
    chain.state === "matches" ? (["match", PROOF.chainMatches] as const)
    : chain.state === "differs" ? (["mismatch", PROOF.chainDiffers] as const)
    : chain.state === "unread" ? (["unknown", PROOF.chainUnread] as const)
    : (["unknown", chain.complete ? PROOF.chainAbsent : PROOF.chainOlder] as const);
  return <p className={`check check-${tone}`}>{t(text)}</p>;
}

function AuditStep({ e }: { e: Evidence }) {
  const [result, setResult] = useState<AuditProof | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function run() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await verifyAudit(api, e.signed.mandate.id, e.hash));
    } catch (err) {
      setError(err);
    }
    setBusy(false);
  }

  const head = e.auditEntries?.at(-1);
  return (
    <Step n={6} title={t(PROOF.step6)}>
      <p className="muted small">{t(PROOF.auditLead)}</p>
      {e.auditEntries === null ? (
        <Unavailable><p>{t(e.mock ? PROOF.mockBody : PROOF.logUnread)}</p></Unavailable>
      ) : (
        <>
          <dl>
            <Field label={t(PROOF.auditEntries)} source="local">{e.auditEntries.length}</Field>
            {head ? <Field label={t(PROOF.auditHead)} source="local" mono>{head.hash}</Field> : null}
          </dl>
          <button type="button" className="btn btn-primary" onClick={() => void run()} disabled={busy}>{t(busy ? PROOF.verifying : PROOF.verify)}</button>
        </>
      )}
      <Failure error={error} />
      {result ? (
        <div role="status" className="stack">
          <p className={`check check-${result.gateway.ok ? "match" : "mismatch"}`}>
            {t(PROOF.auditGateway)}: {t(result.gateway.ok ? PROOF.auditOk : PROOF.auditBad)}
            {result.gateway.ok ? null : <span className="small">{t(PROOF.auditEntry)} {result.gateway.seq}: {result.gateway.reason}</span>}
          </p>
          <p className={`check check-${result.here.ok && result.here.startsWithMandate ? "match" : "mismatch"}`}>
            {t(PROOF.auditHere)}: {t(result.here.ok && result.here.startsWithMandate ? PROOF.auditOk : PROOF.auditBad)}
            <span className="small">{t(PROOF.auditEntries)}: {result.here.entries}</span>
          </p>
        </div>
      ) : null}
    </Step>
  );
}
