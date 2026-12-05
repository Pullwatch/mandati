// Contract tests: every fixture validates, signatures verify, money converts, audit chain holds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  Approval,
  AuditEntry,
  Cart,
  Decision,
  Offer,
  Order,
  PaymentRequest,
  SignedMandate,
  canonicalJson,
  formatGel,
  gelToTetri,
  generateSigner,
  isId,
  newId,
  signMandate,
  sumTetri,
  tetriToGel,
  verifyAuditChain,
  verifySignedMandate,
} from "../src/index.ts";

const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
const load = (name: string): unknown => JSON.parse(readFileSync(path.join(fixturesDir, name), "utf8"));

// Every fixture file must be listed here with its schema (tampered mandate is still schema-valid).
const FIXTURE_SCHEMAS: Record<string, z.ZodType> = {
  "mandate.signed.json": SignedMandate,
  "mandate.tampered.json": SignedMandate,
  "cart.grocery.json": Cart,
  "cart.pharmacy.json": Cart,
  "payment-request.grocery.json": PaymentRequest,
  "offers.grocery.json": z.array(Offer),
  "decision.allow.json": Decision,
  "decision.step-up.json": Decision,
  "decision.block.json": Decision,
  "approval.pending.json": Approval,
  "order.held.json": Order,
  "audit.chain.json": z.array(AuditEntry),
};

test("every fixture file has a schema and validates", () => {
  const files = readdirSync(fixturesDir).filter((f) => f.endsWith(".json")).sort();
  assert.deepEqual(files, Object.keys(FIXTURE_SCHEMAS).sort(), "fixture list and FIXTURE_SCHEMAS differ");
  for (const f of files) {
    const r = FIXTURE_SCHEMAS[f]!.safeParse(load(f));
    assert.ok(r.success, `${f}: ${r.success ? "" : z.prettifyError(r.error)}`);
  }
});

test("signed mandate verifies; tampered one does not", async () => {
  assert.equal(await verifySignedMandate(load("mandate.signed.json")), true);
  assert.equal(await verifySignedMandate(load("mandate.tampered.json")), false);
  assert.equal(await verifySignedMandate({ nonsense: true }), false);
});

test("sign/verify round trip with a fresh key; key order does not matter", async () => {
  const { mandate } = SignedMandate.parse(load("mandate.signed.json"));
  const signer = await generateSigner();
  const signed = await signMandate(mandate, signer);
  assert.equal(await verifySignedMandate(signed), true);
  const reversed = Object.fromEntries(Object.entries(signed.mandate).reverse());
  assert.notEqual(JSON.stringify(reversed), JSON.stringify(signed.mandate));
  assert.equal(await verifySignedMandate({ ...signed, mandate: reversed }), true);
  const other = await generateSigner();
  assert.equal(await verifySignedMandate({ ...signed, signature: { ...signed.signature, publicKey: other.publicKey } }), false);
});

test("money converts without floats", () => {
  assert.equal(gelToTetri("250"), 25000);
  assert.equal(gelToTetri("80.00"), 8000);
  assert.equal(gelToTetri("0.1"), 10);
  assert.equal(gelToTetri(" 12.05 "), 1205);
  for (const bad of ["", "-1", "1.234", "1,50", "abc", "1e3", ".5"]) {
    assert.throws(() => gelToTetri(bad), undefined, bad);
  }
  assert.equal(tetriToGel(1205), "12.05");
  assert.equal(tetriToGel(5), "0.05");
  assert.equal(tetriToGel(-150), "-1.50");
  assert.equal(formatGel(9430), "94.30 ₾");
  assert.throws(() => tetriToGel(1.5));
  assert.equal(sumTetri([10, 20, 30]), 60);
  for (const t of [0, 1, 99, 100, 12345, 25000]) assert.equal(gelToTetri(tetriToGel(t)), t);
});

test("cart totals are enforced by the schema", () => {
  const cart = Cart.parse(load("cart.pharmacy.json"));
  assert.equal(cart.totalTetri, 9430);
  assert.equal(Cart.safeParse({ ...cart, totalTetri: cart.totalTetri - 1 }).success, false);
  const items = cart.items.map((i, n) => (n === 0 ? { ...i, lineTotalTetri: i.lineTotalTetri + 1 } : i));
  assert.equal(Cart.safeParse({ ...cart, items }).success, false);
  assert.equal(Cart.safeParse({ ...cart, totalTetri: 94.3 }).success, false);
});

test("decision invariants", () => {
  const stepUp = Decision.parse(load("decision.step-up.json"));
  const { approvalId: _drop, ...noApproval } = stepUp;
  assert.equal(Decision.safeParse(noApproval).success, false);
  const block = Decision.parse(load("decision.block.json"));
  assert.equal(Decision.safeParse({ ...block, reasons: [] }).success, false);
});

test("poisoned offer is flagged", () => {
  const offers = z.array(Offer).parse(load("offers.grocery.json"));
  assert.ok(offers.some((o) => o.flags.some((f) => f.kind === "instruction")));
  assert.ok(offers.every((o) => o.source === "mock"));
});

test("audit chain verifies and detects tampering", async () => {
  const chain = z.array(AuditEntry).parse(load("audit.chain.json"));
  assert.deepEqual(await verifyAuditChain(chain), { ok: true });
  const edited = structuredClone(chain);
  edited[1]!.payload.amountTetri = 1;
  assert.deepEqual(await verifyAuditChain(edited), { ok: false, seq: 1, reason: "hash mismatch" });
  assert.deepEqual(await verifyAuditChain(chain.slice(1)), { ok: false, seq: 0, reason: "seq gap" });
});

test("ids and canonical json", () => {
  for (const p of ["mnd", "ord", "cart", "apr"] as const) {
    const id = newId(p);
    assert.ok(isId(p, id), id);
  }
  assert.equal(isId("mnd", "ord_abcdefgh"), false);
  assert.equal(canonicalJson({ b: 1, a: [2, { d: null, c: "x" }], u: undefined }), '{"a":[2,{"c":"x","d":null}],"b":1}');
  assert.throws(() => canonicalJson({ x: Number.NaN }));
});
