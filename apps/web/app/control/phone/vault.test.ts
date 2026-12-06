// Vault screen data with mocked solana-adapter and Gateway responses.
// Run: node --test "app/control/phone/*.test.ts" (from apps/web).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mandateHash } from "@mandati/shared";
import { createClient } from "../../../lib/api.ts";
import { isAllowed } from "../../../lib/proxy.ts";
import { PROGRAM_ID, explorerAddress, explorerTx, loadVault, toChainPayments } from "./vault.ts";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..", "packages", "shared", "fixtures");
const fixture = (name: string) => JSON.parse(readFileSync(path.join(fixtures, name), "utf8"));
const signed = fixture("mandate.signed.json");
const heldOrder = fixture("order.held.json");
const MND = signed.mandate.id as string;
const VAULT = "66tNpWGDCEkEHondhtknbWF7UKhHfx9oQA8z9zbYYnXa";
const SIG = "5GMjhB5YtgHi6xBaDaVYwDdTagymmuh5cd3pHTSt1sUg44GzeqEsdd6TfM2UGRqzwaAJEvEZSzUkTHKE52K95BJk";
const solOrder = { ...heldOrder, id: "ord_solanademo0002", rail: "solana", status: "captured", railRef: SIG, createdAt: "2026-12-05T10:00:00.000Z" };
const view = { signed, status: "active", spentTetri: 5_940, heldTetri: 5_940, remainingBudgetTetri: 13_120 };

type Reply = { status?: number; body: unknown };
function mocks(routes: Record<string, Reply>) {
  const calls: string[] = [];
  const fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const r = routes[url];
    if (!r) throw new TypeError("fetch failed");
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof globalThis.fetch;
  return { client: createClient({ fetch }), fetch, calls };
}

async function vaultBody(over: Record<string, unknown> = {}) {
  return {
    vault: VAULT, mandateHash: await mandateHash(signed.mandate), budgetTetri: 25_000, spentTetri: 5_940, stepUpAboveTetri: 8_000,
    expiresAt: "2026-12-12T09:00:00.000Z", revoked: false, merchants: ["kutaisi-pharmacy", "kutaisi-grocery"],
    explorer: "https://explorer.solana.com/address/11111111111111111111111111111111?cluster=mainnet-beta", ...over,
  };
}

const routes = async (vault: Reply): Promise<Record<string, Reply>> => ({
  [`/api/gateway/mandates/${MND}`]: { body: view },
  [`/api/gateway/orders?mandateId=${MND}`]: { body: [heldOrder, solOrder] },
  [`/api/solana/vaults/${MND}`]: vault,
});

test("the proxy exposes the vault read to the web app", () => {
  assert.equal(isAllowed("solana", "GET", `vaults/${MND}`), true);
  assert.equal(isAllowed("solana", "POST", "payments"), false);
});

test("vault: GET /vaults/:mandateId, explorer links built from validated keys, hash checked", async () => {
  const m = mocks(await routes({ body: await vaultBody() }));
  const load = await loadVault(m.client, MND, { fetch: m.fetch });
  assert.ok(m.calls.includes(`/api/solana/vaults/${MND}`));
  assert.equal(load.state, "ok");
  if (load.state !== "ok") return;
  const d = load.data;
  assert.equal(d.vault?.address, VAULT);
  assert.equal(d.vault?.addressUrl, `https://explorer.solana.com/address/${VAULT}?cluster=devnet`);
  assert.equal(d.programUrl, `https://explorer.solana.com/address/${PROGRAM_ID}?cluster=devnet`);
  assert.equal(d.vault?.left, "190.60 ₾");
  assert.equal(d.vault?.stepUp, "80.00 ₾");
  assert.deepEqual(d.vault?.merchants, ["Kutaisi pharmacy", "Kutaisi grocery"]);
  assert.equal(d.hashCheck, "match");
  assert.deepEqual(d.payments.map((p) => [p.merchant, p.txUrl]), [["Kutaisi grocery", `https://explorer.solana.com/tx/${SIG}?cluster=devnet`]]);
  assert.ok(!JSON.stringify(d).includes("mainnet"), "the adapter's own URL is never used");
});

test("vault whose mandateHash differs from the signed mandate -> mismatch", async () => {
  const m = mocks(await routes({ body: await vaultBody({ mandateHash: "0".repeat(64) }) }));
  const load = await loadVault(m.client, MND, { fetch: m.fetch });
  assert.equal(load.state === "ok" && load.data.hashCheck, "mismatch");
});

test("no vault yet (404) and a mandate without the Solana rail are not errors", async () => {
  const m = mocks(await routes({ status: 404, body: { error: { code: "VAULT_NOT_FOUND", message: "no vault" } } }));
  const load = await loadVault(m.client, MND, { fetch: m.fetch });
  assert.deepEqual(load.state === "ok" && [load.data.vault, load.data.missing], [null, "No vault on-chain for this mandate yet."]);

  const tbcOnly = { ...view, signed: { ...signed, mandate: { ...signed.mandate, rails: ["tbc"] } } };
  const m2 = mocks({ ...(await routes({ body: {} })), [`/api/gateway/mandates/${MND}`]: { body: tbcOnly } });
  const load2 = await loadVault(m2.client, MND, { fetch: m2.fetch });
  assert.equal(load2.state === "ok" && load2.data.missing, "This mandate does not use the Solana rail, so it has no vault.");
  assert.ok(!m2.calls.some((c) => c.includes("/solana/")), "adapter not asked");
});

test("adapter errors are readable: not configured, down, bad shape; Gateway down", async () => {
  const cases: [Reply | null, string][] = [
    [{ status: 503, body: { error: { code: "SOLANA_NOT_CONFIGURED", message: "x" } } }, "The Solana adapter has no devnet keys on this machine."],
    [{ status: 502, body: { error: { code: "SERVICE_DOWN", message: "x" } } }, "The Solana adapter is not reachable."],
    [null, "The Solana adapter is not reachable."],
    [{ body: await vaultBody({ budgetTetri: "250" }) }, "The Solana adapter sent an unexpected response."],
    [{ body: await vaultBody({ explorer: "https://evil.example/x" }) }, "The Solana adapter sent an unexpected response."],
  ];
  for (const [reply, message] of cases) {
    const r = await routes(reply ?? { body: null });
    if (!reply) delete r[`/api/solana/vaults/${MND}`];
    const m = mocks(r);
    assert.deepEqual(await loadVault(m.client, MND, { fetch: m.fetch }), { state: "error", message });
  }
  const down = mocks({});
  assert.deepEqual(await loadVault(down.client, MND, { fetch: down.fetch }), { state: "error", message: "The Gateway is not reachable." });
});

test("explorer links only for valid base58 keys and signatures", () => {
  assert.equal(explorerAddress(PROGRAM_ID), `https://explorer.solana.com/address/${PROGRAM_ID}?cluster=devnet`);
  for (const bad of ["", "0OIl" + "1".repeat(40), "javascript:alert(1)", `${VAULT}?cluster=mainnet`, "a".repeat(45)]) assert.equal(explorerAddress(bad), null, bad);
  assert.equal(explorerTx(SIG), `https://explorer.solana.com/tx/${SIG}?cluster=devnet`);
  assert.equal(explorerTx(VAULT), null, "a pubkey is not a signature");
});

test("solana payments: only the Solana rail; no link without a valid signature", () => {
  const pending = { ...solOrder, id: "ord_solanapending03", status: "authorized", railRef: undefined };
  const rows = toChainPayments([heldOrder, solOrder, pending] as never);
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.orderId === "ord_solanapending03")?.txUrl, null);
});
