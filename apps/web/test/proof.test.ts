// Proof page data: what is read, what is reported unavailable, and that nothing is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendAudit, mandateHash } from "@mandati/shared";
import type { AuditEntry, Order, SignedMandate } from "@mandati/shared";
import { createClient } from "../lib/api.ts";
import type { Vault } from "../lib/contracts.ts";
import { DEFAULT_DRAFT, signDraft } from "../lib/mandate.ts";
import { explorerUrl, loadEvidence, mockEvidence, orderEvidence, programErrorIn, readVault, vaultChecks, verifyAudit, withoutPaths } from "../lib/proof.ts";
import { isAllowed } from "../lib/proxy.ts";

const KEY = "9Adg5xhAF4AuXQdn5UMu7DmUjaR9aXSzzwSj66H38ypK";
const SIG = "3".repeat(88);
const AT = "2026-12-05T09:00:00.000Z";

const signedMandate = () => signDraft(DEFAULT_DRAFT, new Date(AT));

async function vaultFor(signed: SignedMandate, patch: Partial<Vault> = {}): Promise<Vault> {
  const m = signed.mandate;
  const url = `https://explorer.solana.com/address/${KEY}?cluster=devnet`;
  return {
    vault: KEY, vaultToken: KEY, programId: KEY, owner: KEY, agent: KEY, approver: KEY, mint: KEY,
    mandateId: m.id, mandateHash: await mandateHash(m),
    budgetTetri: m.budgetTetri, spentTetri: 5940, remainingTetri: m.budgetTetri - 5940, vaultBalanceTetri: m.budgetTetri - 5940,
    stepUpAboveTetri: m.stepUpAboveTetri, expiresAt: new Date(Math.floor(Date.parse(m.expiresAt) / 1000) * 1000).toISOString(),
    expired: false, revoked: false, merchants: ["kutaisi-grocery"], receiptCount: 0, receipts: [], explorer: url,
    ...patch,
  };
}

const order = (signed: SignedMandate, patch: Partial<Order> = {}): Order => ({
  id: "ord_aaaaaaaaaaaaaaaaaaaa", mandateId: signed.mandate.id, cartId: "cart_aaaaaaaaaaaaaaaaaaaa", merchantId: "kutaisi-grocery",
  rail: "solana", amountTetri: 5940, currency: "GEL", status: "captured", decision: "ALLOW", railRef: SIG, createdAt: AT, updatedAt: AT, ...patch,
});

async function chain(signed: SignedMandate, extra: [AuditEntry["type"], string, Record<string, unknown>][] = []): Promise<AuditEntry[]> {
  const m = signed.mandate;
  const log: AuditEntry[] = [];
  for (const [type, refId, payload] of [["mandate.registered", m.id, { mandateHash: await mandateHash(m) }] as const, ...extra]) {
    log.push(await appendAudit(log.at(-1) ?? null, { at: AT, type, mandateId: m.id, refId, payload }));
  }
  return log;
}

type Answers = Record<string, () => Response>;

/** A client whose fetch answers by proxy path; a missing path means the service is down. */
function client(answers: Answers) {
  const calls: string[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input).replace(/^\/api\//, "").replace(/\?.*$/, "");
    calls.push(`${init?.method ?? "GET"} ${url}`);
    const answer = answers[url];
    if (!answer) return Response.json({ error: { code: "SERVICE_DOWN", message: "not reachable" } }, { status: 502 });
    return answer();
  }) as unknown as typeof globalThis.fetch;
  return { api: createClient({ fetch }), calls };
}

const health = (mode: string, missing?: string[]) => () => Response.json({ ok: true, service: "solana-adapter", mode, ...(missing ? { missing } : {}) });
const apiError = (status: number, code: string) => () => Response.json({ error: { code, message: code, details: {} } }, { status });

test("the vault is only ever read: the proxy exposes no vault write", () => {
  assert.equal(isAllowed("solana", "GET", "vaults/mnd_abc"), true);
  for (const path of ["vaults", "vaults/mnd_abc", "vaults/mnd_abc/revoke", "payments"]) {
    assert.equal(isAllowed("solana", "POST", path), false, path);
  }
});

test("an adapter that is down or unconfigured gives an unavailable vault with no values", async () => {
  const signed = await signedMandate();
  const down = await readVault(client({}).api, signed);
  assert.deepEqual([down.state, down.state === "unavailable" && down.why], ["unavailable", "adapter_down"]);

  const bare = client({ "solana/health": health("unconfigured", ["AGENT_KEYPAIR_PATH (C:\\Users\\x\\mandati-keys\\agent.json)"]) });
  const unconfigured = await readVault(bare.api, signed);
  assert.deepEqual(unconfigured, { state: "unavailable", why: "unconfigured", detail: "AGENT_KEYPAIR_PATH" });
  assert.equal(bare.calls.length, 1, "no vault read without keys");
});

test("vault errors keep their cause", async () => {
  const signed = await signedMandate();
  const path = `solana/vaults/${signed.mandate.id}`;
  for (const [status, code, why] of [[404, "VAULT_NOT_FOUND", "no_vault"], [502, "SOLANA_UNAVAILABLE", "error"]] as const) {
    const got = await readVault(client({ "solana/health": health("devnet"), [path]: apiError(status, code) }).api, signed);
    assert.equal(got.state === "unavailable" && got.why, why);
  }
  const half = await readVault(client({ "solana/health": health("devnet"), [path]: () => Response.json({ vault: KEY }) }).api, signed);
  assert.equal(half.state, "unavailable", "a partial answer is not shown");
});

test("a mandate without the solana rail never asks the adapter", async () => {
  const signed = await signDraft({ ...DEFAULT_DRAFT, rails: ["tbc"] }, new Date(AT));
  const c = client({});
  const got = await readVault(c.api, signed);
  assert.equal(got.state === "unavailable" && got.why, "no_solana_rail");
  assert.equal(c.calls.length, 0);
});

test("vault fields are compared with the signed mandate", async () => {
  const signed = await signedMandate();
  const hash = await mandateHash(signed.mandate);
  assert.deepEqual(vaultChecks(signed, hash, await vaultFor(signed)).map((c) => c.result), ["match", "match", "match", "match"]);
  const forged = await vaultFor(signed, { budgetTetri: 99_999, mandateHash: "0".repeat(64) });
  assert.deepEqual(vaultChecks(signed, hash, forged).map((c) => c.result), ["mismatch", "mismatch", "match", "match"]);
});

test("an order is matched to its on-chain receipt, and absence is not a match", async () => {
  const signed = await signedMandate();
  const receipt = { receipt: KEY, orderId: order(signed).id, merchant: "kutaisi-grocery", amountTetri: 5940, paidAt: AT, approved: false, signature: SIG, explorer: "https://explorer.solana.com/tx/x" };
  const read = async (patch: Partial<Vault>) => ({ state: "read" as const, cluster: "devnet", vault: await vaultFor(signed, patch) });

  const good = orderEvidence(order(signed), [], await read({ receiptCount: 1, receipts: [receipt] }), null);
  assert.equal(good.chain?.state, "matches");
  assert.equal(good.txUrl, `https://explorer.solana.com/tx/${SIG}?cluster=devnet`);

  const wrong = orderEvidence(order(signed), [], await read({ receiptCount: 1, receipts: [{ ...receipt, amountTetri: 1 }] }), null);
  assert.equal(wrong.chain?.state, "differs");
  assert.deepEqual(orderEvidence(order(signed), [], await read({ receiptCount: 9, receipts: [] }), null).chain, { state: "absent", complete: false });
  assert.deepEqual(orderEvidence(order(signed), [], await read({ receiptCount: null, receipts: null }), null).chain, { state: "unread" });
  assert.equal(orderEvidence(order(signed, { rail: "tbc", railRef: "hold_1" }), [], await read({}), "held").txUrl, null);
});

test("decisions, approval and a program refusal come from the audit log", async () => {
  const signed = await signedMandate();
  const o = order(signed, { status: "failed", railRef: undefined });
  const detail = 'solana 422 {"error":{"code":"VAULT_REJECTED","details":{"programError":"MerchantNotAllowed"}}}';
  const log = await chain(signed, [
    ["payment.decided", o.id, { decision: "STEP_UP", reasons: ["ABOVE_STEP_UP_THRESHOLD"] }],
    ["approval.decided", "apr_aaaaaaaaaaaaaaaaaaaa", { orderId: o.id, status: "approved", decidedBy: "telegram:1" }],
    ["payment.decided", o.id, { decision: "ALLOW", reasons: [], afterApproval: true }],
    ["rail.failed", o.id, { rail: "solana", detail }],
  ]);
  const got = orderEvidence(o, log, { state: "unavailable", why: "adapter_down", detail: "" }, null);
  assert.deepEqual(got.decisions.map((d) => [d.decision, d.afterApproval]), [["STEP_UP", false], ["ALLOW", true]]);
  assert.deepEqual(got.approval, { status: "approved", decidedBy: "telegram:1" });
  assert.equal(got.programError, "MerchantNotAllowed");
  assert.equal(programErrorIn("tbc 402 {}"), null);
});

test("explorer links are devnet and only for base58 ids", () => {
  assert.equal(explorerUrl("address", KEY), `https://explorer.solana.com/address/${KEY}?cluster=devnet`);
  assert.equal(explorerUrl("tx", "hold_94e81c"), null);
  assert.equal(explorerUrl("tx", `${SIG}/../..`), null);
});

test("evidence and audit verify against a Gateway, with the adapter down", async () => {
  const signed = await signedMandate();
  const id = signed.mandate.id;
  const log = await chain(signed);
  const view = { signed, status: "active", spentTetri: 0, heldTetri: 0, remainingBudgetTetri: 25_000 };
  const c = client({
    [`gateway/mandates/${id}`]: () => Response.json(view),
    "gateway/orders": () => Response.json([]),
    "gateway/audit": () => Response.json(log),
    "gateway/audit/verify": () => Response.json({ ok: false, seq: 0, reason: "hash mismatch" }),
  });
  const e = await loadEvidence(c.api, id);
  assert.equal(e.signatureOk, true);
  assert.equal(e.registeredHash, e.hash);
  assert.deepEqual(e.orders, []);
  assert.equal(e.vault.state, "unavailable");

  const audit = await verifyAudit(c.api, id, e.hash);
  assert.deepEqual(audit.gateway, { ok: false, seq: 0, reason: "hash mismatch" }, "the Gateway's verdict is not overridden");
  assert.deepEqual([audit.here.ok, audit.here.startsWithMandate, audit.here.entries], [true, true, 1]);
});

test("a changed mandate fails the signature check; a mock mandate shows no Gateway data", async () => {
  const signed = await signedMandate();
  const forged: SignedMandate = { ...signed, mandate: { ...signed.mandate, budgetTetri: 99_999 } };
  assert.equal((await mockEvidence(forged)).signatureOk, false);
  const e = await mockEvidence(signed);
  assert.deepEqual([e.signatureOk, e.orders, e.auditEntries, e.view, e.vault.state], [true, null, null, null, "unavailable"]);
});

test("local key paths are cut out of rail answers", () => {
  const detail = 'solana 503 {"missing":["AGENT_KEYPAIR_PATH (C:\\Users\\a b\\agent.json)","OWNER_KEYPAIR_PATH (/home/x/deployer.json)"]}';
  assert.equal(withoutPaths(detail), 'solana 503 {"missing":["AGENT_KEYPAIR_PATH","OWNER_KEYPAIR_PATH"]}');
});
