import assert from "node:assert/strict";
import { createHash, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  associatedTokenAddress,
  b58decode,
  b58encode,
  compileMessage,
  isOnCurve,
  keypairFromSeed,
  pubkey,
  shortvec,
  signTransaction,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
} from "../src/solana.ts";
import { randomKeypair } from "./helpers.ts";

const devnet = JSON.parse(readFileSync(new URL("../../../scripts/solana/devnet.json", import.meta.url), "utf8"));


test("base58 round-trips, keeps leading zeros", () => {
  assert.equal(b58encode(new Uint8Array(32)), "11111111111111111111111111111111");
  assert.deepEqual(b58decode("11111111111111111111111111111111"), new Uint8Array(32));
  for (let i = 0; i < 50; i++) {
    const bytes = new Uint8Array(createHash("sha256").update(String(i)).digest());
    bytes[0] = i % 3 === 0 ? 0 : bytes[0]!;
    assert.deepEqual(b58decode(b58encode(bytes)), bytes);
  }
  assert.throws(() => b58decode("0OIl"));
  assert.throws(() => pubkey("abc"));
});

test("associated token addresses match the real devnet accounts (spl-token vectors)", () => {
  const mint = pubkey(devnet.devgelMint);
  assert.equal(associatedTokenAddress(pubkey(devnet.owner.wallet), mint).base58, devnet.owner.tokenAccount);
  for (const m of Object.values(devnet.merchants) as { wallet: string; tokenAccount: string }[]) {
    assert.equal(associatedTokenAddress(pubkey(m.wallet), mint).base58, m.tokenAccount);
  }
});

test("curve check: wallets are on the curve, PDAs are not", () => {
  assert.equal(isOnCurve(pubkey(devnet.owner.wallet).bytes), true);
  assert.equal(isOnCurve(pubkey(devnet.agent).bytes), true);
  assert.equal(isOnCurve(pubkey(devnet.owner.tokenAccount).bytes), false);
});

test("shortvec encoding", () => {
  assert.deepEqual(shortvec(0), [0]);
  assert.deepEqual(shortvec(127), [0x7f]);
  assert.deepEqual(shortvec(128), [0x80, 0x01]);
  assert.deepEqual(shortvec(16384), [0x80, 0x80, 0x01]);
});

test("keypair from seed signs verifiably; mismatched public key is refused", () => {
  const kp = randomKeypair();
  const msg = new TextEncoder().encode("hello");
  const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), kp.publicKey.bytes]);
  assert.ok(verify(null, msg, { key: spki, format: "der", type: "spki" }, kp.sign(msg)));
  assert.throws(() => keypairFromSeed(new Uint8Array(32), new Uint8Array(32).fill(1)));
});

test("legacy message: payer first, signers then writable then readonly, signatures verify", () => {
  const payer = randomKeypair();
  const cosigner = randomKeypair();
  const writable = pubkey(new Uint8Array(32).fill(7));
  const program = pubkey(new Uint8Array(32).fill(9));
  const { message, signers } = compileMessage(
    payer.publicKey,
    [
      {
        programId: program,
        keys: [
          { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
          { pubkey: writable, isSigner: false, isWritable: true },
          { pubkey: cosigner.publicKey, isSigner: true, isWritable: false },
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        ],
        data: Uint8Array.of(1, 2, 3),
      },
    ],
    SYSTEM_PROGRAM.base58,
  );
  assert.deepEqual([...message.slice(0, 3)], [2, 1, 2]); // 2 signers, 1 readonly signer, 2 readonly unsigned
  assert.deepEqual(signers.map((s) => s.base58), [payer.publicKey.base58, cosigner.publicKey.base58]);
  const keys = Array.from({ length: message[3]! }, (_, i) => b58encode(message.slice(4 + 32 * i, 36 + 32 * i)));
  assert.deepEqual(keys, [payer.publicKey.base58, cosigner.publicKey.base58, writable.base58, TOKEN_PROGRAM.base58, program.base58]);

  const { wire, signature } = signTransaction(message, signers, [cosigner, payer]);
  assert.equal(wire[0], 2);
  assert.equal(signature, b58encode(wire.slice(1, 65)));
  assert.deepEqual(wire.slice(129), message);
  assert.throws(() => signTransaction(message, signers, [payer]), /missing signer/);
});
