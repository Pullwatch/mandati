import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { pubkey, Writer } from "../src/solana.ts";
import { decodeReceipt, decodeVault, DISCRIMINATORS, payIx, programErrorName, PROGRAM_ERRORS } from "../src/vault.ts";

const anchorDisc = (s: string) => [...createHash("sha256").update(s).digest().subarray(0, 8)];

test("discriminators are Anchor's sha256('global:<ix>') / sha256('account:<Name>')", () => {
  assert.deepEqual([...DISCRIMINATORS.create_vault], anchorDisc("global:create_vault"));
  assert.deepEqual([...DISCRIMINATORS.pay], anchorDisc("global:pay"));
  assert.deepEqual([...DISCRIMINATORS.revoke], anchorDisc("global:revoke"));
  assert.deepEqual([...DISCRIMINATORS.Vault], anchorDisc("account:Vault"));
  assert.deepEqual([...DISCRIMINATORS.Receipt], anchorDisc("account:Receipt"));
});

const IDL = new URL("../../../programs/mandate_vault/target/idl/mandate_vault.json", import.meta.url);
test("binding matches the built IDL (accounts order, errors)", { skip: !existsSync(IDL) && "no anchor build here" }, () => {
  const idl = JSON.parse(readFileSync(IDL, "utf8"));
  const ix = (n: string) => idl.instructions.find((i: { name: string }) => i.name === n);
  assert.deepEqual(ix("pay").accounts.map((a: { name: string }) => a.name), ["agent", "approver", "vault", "vault_token", "merchant_token", "mint", "receipt", "token_program", "system_program"]);
  assert.deepEqual(idl.errors.map((e: { code: number; name: string }) => [e.code, e.name]), PROGRAM_ERRORS.map((n, i) => [6000 + i, n]));
});

const ERR_RS = new URL("../../../programs/mandate_vault/programs/mandate_vault/src/error.rs", import.meta.url);
test("error names follow programs/mandate_vault error.rs order", () => {
  const variants = [...readFileSync(ERR_RS, "utf8").matchAll(/^\s+([A-Z]\w+),$/gm)].map((m) => m[1]);
  assert.deepEqual(variants, [...PROGRAM_ERRORS]);
});

test("program errors map to names", () => {
  assert.equal(programErrorName({ InstructionError: [0, { Custom: 6003 }] }), "MerchantNotAllowed");
  assert.equal(programErrorName({ InstructionError: [0, { Custom: 6004 }] }), "ApprovalRequired");
  assert.equal(programErrorName({ InstructionError: [0, { Custom: 0 }] }, ["Allocate: account Address { ... } already in use"]), "AccountAlreadyExists");
  assert.equal(programErrorName({ InstructionError: [0, { Custom: 3012 }] }), "Custom(3012)");
  assert.equal(programErrorName({ InstructionError: [0, "MissingRequiredSignature"] }), "MissingRequiredSignature");
});

test("vault and receipt accounts decode", () => {
  const k = (n: number) => pubkey(new Uint8Array(32).fill(n));
  const w = new Writer().raw(DISCRIMINATORS.Vault).raw(k(1).bytes).raw(k(2).bytes).raw(k(3).bytes).raw(k(4).bytes).raw(new Uint8Array(32).fill(0xab));
  w.string("mnd_test0001").u64(25000).u64(1200).u64(8000).i64(1796000000).u8(0).u32(2).raw(k(5).bytes).raw(k(6).bytes).u8(254);
  const v = decodeVault(w.done());
  assert.equal(v.agent.base58, k(2).base58);
  assert.equal(v.mandateHash, "ab".repeat(32));
  assert.deepEqual([v.mandateId, v.budget, v.spent, v.stepUpAbove, v.expiresAt, v.revoked], ["mnd_test0001", 25000, 1200, 8000, 1796000000, false]);
  assert.deepEqual(v.merchants.map((m) => m.base58), [k(5).base58, k(6).base58]);
  assert.throws(() => decodeVault(new Uint8Array(200)), /not a Vault/);

  const r = decodeReceipt(new Writer().raw(DISCRIMINATORS.Receipt).raw(k(1).bytes).string("ord_x0000001").raw(k(5).bytes).u64(9430).i64(1).u8(1).u8(255).done());
  assert.deepEqual([r.orderId, r.amount, r.approved, r.merchant.base58], ["ord_x0000001", 9430, true, k(5).base58]);
});

test("pay without approval passes the program id in the optional approver slot", () => {
  const program = pubkey(new Uint8Array(32).fill(9));
  const base = { programId: program, agent: pubkey(new Uint8Array(32).fill(1)), vault: pubkey(new Uint8Array(32).fill(2)), mint: pubkey(new Uint8Array(32).fill(3)), merchantToken: pubkey(new Uint8Array(32).fill(4)), orderId: "ord_x0000001", amount: 500 };
  const none = payIx({ ...base, approver: null });
  assert.equal(none.keys[1]!.pubkey.base58, program.base58);
  assert.equal(none.keys[1]!.isSigner, false);
  const signed = payIx({ ...base, approver: pubkey(new Uint8Array(32).fill(8)) });
  assert.equal(signed.keys[1]!.isSigner, true);
  // data = disc + borsh string + u64
  assert.deepEqual([...none.data.subarray(8, 12)], [12, 0, 0, 0]);
  assert.equal(Buffer.from(none.data).readBigUInt64LE(24), 500n);
});
