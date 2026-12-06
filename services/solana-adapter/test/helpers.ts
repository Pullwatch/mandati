import { generateKeyPairSync, verify } from "node:crypto";
import { decodeMessage } from "../src/guard.ts";
import { b58encode, keypairFromSeed, pubkey, Reader, TOKEN_PROGRAM, TxError, Writer, type AccountInfo, type Keypair, type Pubkey, type Rpc } from "../src/solana.ts";
import { decodeVault, DISCRIMINATORS, type VaultState } from "../src/vault.ts";

/** Fresh throwaway Ed25519 keypair (tests never touch the real devnet keys). */
export function randomKeypair() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const d = (privateKey.export({ format: "jwk" }) as { d: string }).d;
  return keypairFromSeed(new Uint8Array(Buffer.from(d, "base64url")));
}

/** Keypair that counts how often it was asked to sign. */
export function spyKeypair(kp: Keypair = randomKeypair()) {
  const spy = { publicKey: kp.publicKey, signed: 0, sign: (m: Uint8Array) => (spy.signed++, kp.sign(m)) };
  return spy;
}

export const tokenData = (mint: Pubkey, owner: Pubkey, amount: bigint) =>
  new Writer().raw(mint.bytes).raw(owner.bytes).u64(amount).raw(new Uint8Array(165 - 72)).done();
const amountOf = (data: Uint8Array) => Buffer.from(data).readBigUInt64LE(64);

export function vaultData(v: VaultState): Uint8Array {
  const w = new Writer().raw(DISCRIMINATORS.Vault).raw(v.owner.bytes).raw(v.agent.bytes).raw(v.approver.bytes).raw(v.mint.bytes).raw(Buffer.from(v.mandateHash, "hex"));
  w.string(v.mandateId).u64(v.budget).u64(v.spent).u64(v.stepUpAbove).i64(v.expiresAt).u8(v.revoked ? 1 : 0).u32(v.merchants.length);
  for (const m of v.merchants) w.raw(m.bytes);
  return w.u8(255).done();
}

type Ix = { program: Pubkey; accounts: Pubkey[]; data: Uint8Array };
type Accounts = Map<string, AccountInfo>;

/**
 * MOCK chain: an in-memory stand-in for devnet + mandate_vault, enough for the adapter's tests.
 * It is NOT the program; the real rules are tested in programs/mandate_vault (LiteSVM).
 */
export function fakeChain({ programId, mint }: { programId: Pubkey; mint: Pubkey }) {
  const accounts: Accounts = new Map();
  const sent: { payer: string; extra: string[]; signature: string }[] = [];
  const simulated: Uint8Array[] = [];
  const hooks: { afterSimulate?: (post: Accounts) => void } = {};

  /** Applies one instruction to `state`; `signers` are the keys the message header marks as signers. */
  function execute(state: Accounts, ix: Ix, signers: Set<string>) {
    const refuse = (code: number, log = `Program log: AnchorError ${code}`): never => {
      throw new TxError({ InstructionError: [0, { Custom: code }] }, [log]);
    };
    const key = (i: number) => ix.accounts[i]!.base58;
    const put = (k: string, owner: Pubkey, data: Uint8Array) => state.set(k, { owner: owner.base58, data });
    const disc = [...ix.data.subarray(0, 8)].join();
    const r = new Reader(ix.data.subarray(8));
    if (disc === DISCRIMINATORS.create_vault.join()) {
      const mandateHash = Buffer.from(r.bytes(32)).toString("hex");
      const mandateId = r.string();
      const [budget, stepUpAbove, expiresAt] = [Number(r.u64()), Number(r.u64()), Number(r.i64())];
      const [agent, approver] = [r.pubkey(), r.pubkey()];
      const merchants = Array.from({ length: r.u32() }, () => r.pubkey());
      put(key(1), programId, vaultData({ owner: ix.accounts[0]!, agent, approver, mint, mandateHash, mandateId, budget, spent: 0, stepUpAbove, expiresAt, revoked: false, merchants }));
      put(key(4), TOKEN_PROGRAM, tokenData(mint, ix.accounts[1]!, BigInt(budget)));
    } else if (disc === DISCRIMINATORS.pay.join()) {
      const orderId = r.string();
      const amount = Number(r.u64());
      const v = decodeVault(state.get(key(2))!.data);
      const dest = state.get(key(4))!.data;
      const wallet = pubkey(dest.subarray(32, 64));
      const approved = signers.has(key(1));
      if (state.has(key(6))) refuse(0, "Allocate: account already in use");
      if (v.revoked) refuse(6000);
      if (!v.merchants.some((m) => m.base58 === wallet.base58)) refuse(6003);
      if (v.spent + amount > v.budget) refuse(6002);
      if (amount > v.stepUpAbove && !approved) refuse(6004);
      put(key(2), programId, vaultData({ ...v, spent: v.spent + amount }));
      put(key(3), TOKEN_PROGRAM, tokenData(mint, ix.accounts[2]!, amountOf(state.get(key(3))!.data) - BigInt(amount)));
      put(key(4), TOKEN_PROGRAM, tokenData(mint, wallet, amountOf(dest) + BigInt(amount)));
      put(key(6), programId, new Writer().raw(DISCRIMINATORS.Receipt).raw(ix.accounts[2]!.bytes).string(orderId).raw(wallet.bytes).u64(amount).i64(1000 + sent.length).u8(approved ? 1 : 0).u8(255).done());
    } else if (disc === DISCRIMINATORS.revoke.join()) {
      const v = decodeVault(state.get(key(1))!.data);
      put(key(1), programId, vaultData({ ...v, revoked: true }));
      put(key(2), TOKEN_PROGRAM, tokenData(mint, ix.accounts[1]!, 0n));
    }
  }

  function run(state: Accounts, message: Uint8Array) {
    const m = decodeMessage(message);
    const signers = m.keys.slice(0, m.numSigners);
    for (const ix of m.instructions) if (ix.program.base58 === programId.base58) execute(state, ix, new Set(signers.map((k) => k.base58)));
    return signers;
  }

  const rpc: Rpc = {
    async getAccountData(a) {
      return accounts.get(a.base58)?.data ?? null;
    },
    async getAccounts(list) {
      return { slot: 1, accounts: list.map((a) => accounts.get(a.base58) ?? null) };
    },
    async findAccounts(program, match) {
      return [...accounts]
        .filter(([, i]) => i.owner === program.base58 && match.every((m) => b58encode(i.data.subarray(m.offset, m.offset + m.bytes.length)) === b58encode(m.bytes)))
        .map(([k, i]) => ({ address: pubkey(k), data: i.data }));
    },
    async firstSignature(a) {
      return accounts.has(a.base58) ? `sig-created-${a.base58.slice(0, 6)}` : null;
    },
    async latestBlockhash() {
      return pubkey(new Uint8Array(32).fill(5)).base58;
    },
    async simulate(message, watch) {
      simulated.push(message);
      const state: Accounts = new Map(accounts);
      try {
        run(state, message);
      } catch (e) {
        if (e instanceof TxError) return { err: e.err, logs: e.logs, accounts: null };
        throw e;
      }
      hooks.afterSimulate?.(state);
      return { err: null, logs: [], accounts: watch.map((a) => state.get(a.base58) ?? null) };
    },
    async sendSigned(wire, signature) {
      const n = wire[0]!;
      const message = wire.subarray(1 + 64 * n);
      const signers = run(accounts, message);
      signers.forEach((k, i) => {
        const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), k.bytes]);
        if (!verify(null, message, { key: spki, format: "der", type: "spki" }, wire.subarray(1 + 64 * i, 65 + 64 * i))) throw new Error("bad signature");
      });
      sent.push({ payer: signers[0]!.base58, extra: signers.slice(1).map((k) => k.base58), signature });
      return signature;
    },
    async sendAndConfirm(payer, ixs, extra = []) {
      const signers = new Set([payer, ...extra].map((k) => k.publicKey.base58));
      for (const ix of ixs) execute(accounts, { program: ix.programId, accounts: ix.keys.map((k) => k.pubkey), data: ix.data }, signers);
      const signature = `sig-${sent.length + 1}`;
      sent.push({ payer: payer.publicKey.base58, extra: extra.map((k) => k.publicKey.base58), signature });
      return signature;
    },
  };
  return { rpc, accounts, sent, simulated, hooks };
}
