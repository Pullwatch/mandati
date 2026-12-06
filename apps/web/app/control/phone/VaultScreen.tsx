"use client";
// Vault: the mandate's Solana vault on devnet (lock #2), with Explorer links for the vault, the program and each payment.
import { HOSTED_DEMO } from "../../../lib/hostedRoutes.ts";
import { EmptyBlock, ErrorBlock, ExternalLink, LoadingBlock, BackBar } from "./states.tsx";
import type { Load } from "./live.ts";
import type { VaultModel } from "./vault.ts";

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

const short = (s: string) => `${s.slice(0, 6)}…${s.slice(-6)}`;

export function VaultScreen({ load, onBack, onRetry }: { load: Load<VaultModel> | null; onBack: () => void; onRetry: () => void }) {
  return (
    <section className="ph-page" aria-labelledby="ph-vault-title">
      <BackBar onBack={onBack} />
      <h1 id="ph-vault-title" className="ph-title ph-title-pad">Vault</h1>
      <p className="ph-apr-how">Lock #2: the Solana program enforces the mandate on-chain, even if the agent is hijacked.</p>
      {!load ? (
        <EmptyBlock title="No mandate connected" note="Sign a mandate in the wallet app on this device, or open this page with ?mandate=mnd_…" />
      ) : load.state === "loading" ? (
        <LoadingBlock label="Loading vault from devnet…" />
      ) : load.state === "error" ? (
        <ErrorBlock message={load.message} onRetry={onRetry} />
      ) : (
        <VaultBody m={load.data} />
      )}
    </section>
  );
}

function VaultBody({ m }: { m: VaultModel }) {
  const v = m.vault;
  return (
    <>
      <p className="ph-live-note">{HOSTED_DEMO ? <><span className="ph-src ph-src-demo">Demo data</span> recorded, not read from Solana</> : <><span className="ph-src ph-src-live">Live</span> Solana devnet</>}</p>
      {v ? (
        <div className="ph-card ph-vault-card">
          <span className="ph-wallet-top">
            <span className="ph-card-kicker">Vault account</span>
            <span className={`ph-chip ${v.revoked ? "ph-chip-revoked" : "ph-chip-active"}`}>{v.revoked ? "Revoked" : "Active"}</span>
          </span>
          <span className="ph-wallet-amount">
            {v.left}
            <span className="ph-wallet-of"> left of {v.budget}</span>
          </span>
          <span className="ph-vault-addr">{short(v.address)}</span>
          {v.addressUrl ? <ExternalLink href={v.addressUrl} label="Vault account">View vault on Explorer</ExternalLink> : null}
        </div>
      ) : (
        <EmptyBlock title="No vault" note={m.missing ?? undefined} />
      )}

      {v ? (
        <dl className="ph-dl">
          <div className="ph-dl-row"><dt>Spent on-chain</dt><dd>{v.spent}</dd></div>
          {v.stepUp ? <div className="ph-dl-row"><dt>Co-sign above</dt><dd>{v.stepUp}</dd></div> : null}
          <div className="ph-dl-row"><dt>Shops</dt><dd>{v.merchants ? v.merchants.join(", ") : "Not reported"}</dd></div>
          <div className="ph-dl-row"><dt>Expires</dt><dd>{when(v.expiresAt)}</dd></div>
          <div className="ph-dl-row">
            <dt>Signed mandate</dt>
            <dd className={`ph-hash-${m.hashCheck}`}>
              {m.hashCheck === "match" ? "Hash matches" : m.hashCheck === "mismatch" ? "Hash does NOT match" : "Not checked"}
            </dd>
          </div>
        </dl>
      ) : null}

      <h2 className="ph-group">Program</h2>
      <div className="ph-dl ph-dl-solo">
        <div className="ph-dl-row">
          <dt>mandate_vault</dt>
          <dd><ExternalLink href={m.programUrl} label="mandate_vault program">{short(m.programId)}</ExternalLink></dd>
        </div>
      </div>

      <h2 className="ph-group">Solana payments</h2>
      {m.payments.length === 0 ? (
        <p className="ph-apr-how">No payments on the Solana rail yet.</p>
      ) : (
        <ul className="ph-pay-list" aria-label="Solana payments">
          {m.payments.map((p) => (
            <li key={p.orderId} className="ph-pay">
              <span className="ph-pay-main">
                <span className="ph-pay-merchant">{p.merchant}</span>
                <span className="ph-pay-amount">{p.amount}</span>
              </span>
              <span className="ph-pay-meta">
                <span className="ph-state-chip ph-tone-ok">{p.status}</span>
                {p.txUrl && p.signature ? (
                  <ExternalLink href={p.txUrl} label={`Transaction for ${p.merchant} ${p.amount}`}>Tx {short(p.signature)}</ExternalLink>
                ) : (
                  <span className="ph-pay-when">No transaction yet</span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
