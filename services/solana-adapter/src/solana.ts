// Minimal Solana client on node:crypto + fetch (no Solana JS dependency):
// base58, Ed25519 keypairs, PDAs, legacy transactions, JSON-RPC.
import { createHash, createPrivateKey, sign as edSign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";

// ---------- base58 ----------
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function b58encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = "";
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = "1" + s;
  }
  return s;
}

export function b58decode(s: string): Uint8Array {
  let n = 0n;
  for (const ch of s) {
    const i = B58.indexOf(ch);
    if (i < 0) throw new Error(`invalid base58 character '${ch}'`);
    n = n * 58n + BigInt(i);
  }
  const out: number[] = [];
  while (n > 0n) {
    out.unshift(Number(n % 256n));
    n /= 256n;
  }
  for (const ch of s) {
    if (ch !== "1") break;
    out.unshift(0);
  }
  return Uint8Array.from(out);
}

// ---------- public keys ----------
/** A 32-byte public key. Construct with `pubkey()` so the length is checked. */
export type Pubkey = { readonly bytes: Uint8Array; readonly base58: string };

export function pubkey(input: string | Uint8Array): Pubkey {
  const bytes = typeof input === "string" ? b58decode(input) : Uint8Array.from(input);
  if (bytes.length !== 32) throw new Error(`public key must be 32 bytes, got ${bytes.length}`);
  return { bytes, base58: b58encode(bytes) };
}

export const samePubkey = (a: Pubkey, b: Pubkey) => a.base58 === b.base58;

export const SYSTEM_PROGRAM = pubkey("11111111111111111111111111111111");
export const TOKEN_PROGRAM = pubkey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ATA_PROGRAM = pubkey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

// ---------- Ed25519 curve check (PDAs must be OFF the curve) ----------
const P = 2n ** 255n - 19n;
const modp = (a: bigint) => ((a % P) + P) % P;
function powmod(b: bigint, e: bigint): bigint {
  let r = 1n;
  b = modp(b);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
}
const D = modp(-121665n * powmod(121666n, P - 2n));

/** True if the 32 bytes decompress to an Ed25519 point (same test as curve25519-dalek's decompress). */
export function isOnCurve(bytes: Uint8Array): boolean {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i]! & 0x7f : bytes[i]!);
  y = modp(y);
  const y2 = (y * y) % P;
  const u = modp(y2 - 1n);
  const v = modp(D * y2 + 1n);
  if (u === 0n) return true;
  const x2 = (u * powmod(v, P - 2n)) % P;
  return powmod(x2, (P - 1n) / 2n) === 1n; // Euler: x² = u/v has a root
}

export function createProgramAddress(seeds: Uint8Array[], programId: Pubkey): Pubkey | null {
  const h = createHash("sha256");
  for (const s of seeds) {
    if (s.length > 32) throw new Error("PDA seed longer than 32 bytes");
    h.update(s);
  }
  h.update(programId.bytes).update("ProgramDerivedAddress");
  const out = new Uint8Array(h.digest());
  return isOnCurve(out) ? null : pubkey(out);
}

export function findProgramAddress(seeds: Uint8Array[], programId: Pubkey): { address: Pubkey; bump: number } {
  for (let bump = 255; bump >= 0; bump--) {
    const address = createProgramAddress([...seeds, Uint8Array.of(bump)], programId);
    if (address) return { address, bump };
  }
  throw new Error("no viable PDA bump");
}

export const associatedTokenAddress = (owner: Pubkey, mint: Pubkey): Pubkey =>
  findProgramAddress([owner.bytes, TOKEN_PROGRAM.bytes, mint.bytes], ATA_PROGRAM).address;

// ---------- keypairs ----------
export type Keypair = { publicKey: Pubkey; sign(message: Uint8Array): Uint8Array };

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");

/** Solana CLI keypair file: JSON array of 64 bytes (32-byte seed, then 32-byte public key). */
export function loadKeypair(file: string): Keypair {
  const text = readFileSync(file, "utf8");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // The parser's own message quotes the file, which may be key material.
    throw new Error(`${file}: not a Solana keypair file`);
  }
  if (!Array.isArray(raw) || raw.length !== 64) throw new Error(`${file}: not a Solana keypair file`);
  const bytes = Uint8Array.from(raw as number[]);
  return keypairFromSeed(bytes.slice(0, 32), bytes.slice(32));
}

export function keypairFromSeed(seed: Uint8Array, expectedPublic?: Uint8Array): Keypair {
  const key: KeyObject = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });
  const jwk = key.export({ format: "jwk" }) as { x: string };
  const publicKey = pubkey(Buffer.from(jwk.x, "base64url"));
  if (expectedPublic && b58encode(expectedPublic) !== publicKey.base58) throw new Error("keypair file: public key does not match seed");
  return { publicKey, sign: (m) => new Uint8Array(edSign(null, m, key)) };
}

// ---------- transactions (legacy message format) ----------
export type AccountMeta = { pubkey: Pubkey; isSigner: boolean; isWritable: boolean };
export type Instruction = { programId: Pubkey; keys: AccountMeta[]; data: Uint8Array };

export function shortvec(n: number): number[] {
  const out: number[] = [];
  for (;;) {
    const b = n & 0x7f;
    n >>= 7;
    if (n === 0) {
      out.push(b);
      return out;
    }
    out.push(b | 0x80);
  }
}

/** Compiles instructions into a legacy message. The fee payer is the first account. */
export function compileMessage(feePayer: Pubkey, instructions: Instruction[], recentBlockhash: string): { message: Uint8Array; signers: Pubkey[] } {
  const metas = new Map<string, AccountMeta>();
  const add = (m: AccountMeta) => {
    const prev = metas.get(m.pubkey.base58);
    metas.set(m.pubkey.base58, prev ? { pubkey: m.pubkey, isSigner: prev.isSigner || m.isSigner, isWritable: prev.isWritable || m.isWritable } : m);
  };
  add({ pubkey: feePayer, isSigner: true, isWritable: true });
  for (const ix of instructions) {
    for (const k of ix.keys) add(k);
    add({ pubkey: ix.programId, isSigner: false, isWritable: false });
  }
  const rank = (m: AccountMeta) => (m.isSigner ? (m.isWritable ? 0 : 1) : m.isWritable ? 2 : 3);
  const rest = [...metas.values()].filter((m) => m.pubkey.base58 !== feePayer.base58);
  // Stable sort keeps first-seen order inside each group.
  const ordered = [metas.get(feePayer.base58)!, ...rest.sort((a, b) => rank(a) - rank(b))];
  const index = new Map(ordered.map((m, i) => [m.pubkey.base58, i]));

  const bytes: number[] = [];
  bytes.push(
    ordered.filter((m) => m.isSigner).length,
    ordered.filter((m) => m.isSigner && !m.isWritable).length,
    ordered.filter((m) => !m.isSigner && !m.isWritable).length,
  );
  bytes.push(...shortvec(ordered.length));
  for (const m of ordered) bytes.push(...m.pubkey.bytes);
  bytes.push(...pubkey(recentBlockhash).bytes);
  bytes.push(...shortvec(instructions.length));
  for (const ix of instructions) {
    bytes.push(index.get(ix.programId.base58)!);
    bytes.push(...shortvec(ix.keys.length));
    for (const k of ix.keys) bytes.push(index.get(k.pubkey.base58)!);
    bytes.push(...shortvec(ix.data.length));
    bytes.push(...ix.data);
  }
  return { message: Uint8Array.from(bytes), signers: ordered.filter((m) => m.isSigner).map((m) => m.pubkey) };
}

/** Signs a compiled message with every required signer, in account order. */
export function signTransaction(message: Uint8Array, signers: Pubkey[], keypairs: Keypair[]): { wire: Uint8Array; signature: string } {
  const sigs = signers.map((pk) => {
    const kp = keypairs.find((k) => samePubkey(k.publicKey, pk));
    if (!kp) throw new Error(`missing signer ${pk.base58}`);
    return kp.sign(message);
  });
  const wire = Uint8Array.from([...shortvec(sigs.length), ...sigs.flatMap((s) => [...s]), ...message]);
  return { wire, signature: b58encode(sigs[0]!) };
}

// ---------- borsh helpers ----------
export class Writer {
  private parts: number[] = [];
  u8(n: number) {
    this.parts.push(n & 0xff);
    return this;
  }
  u32(n: number) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    this.parts.push(...b);
    return this;
  }
  u64(n: bigint | number) {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(n));
    this.parts.push(...b);
    return this;
  }
  i64(n: bigint | number) {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(BigInt(n));
    this.parts.push(...b);
    return this;
  }
  raw(bytes: Uint8Array | readonly number[]) {
    this.parts.push(...bytes);
    return this;
  }
  string(s: string) {
    const b = Buffer.from(s, "utf8");
    return this.u32(b.length).raw(b);
  }
  done() {
    return Uint8Array.from(this.parts);
  }
}

export class Reader {
  private off = 0;
  private view: Buffer;
  constructor(bytes: Uint8Array) {
    this.view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  private take(n: number) {
    if (this.off + n > this.view.length) throw new Error("account data too short");
    const s = this.view.subarray(this.off, this.off + n);
    this.off += n;
    return s;
  }
  u8() {
    return this.take(1)[0]!;
  }
  u32() {
    return this.take(4).readUInt32LE();
  }
  u64() {
    return this.take(8).readBigUInt64LE();
  }
  i64() {
    return this.take(8).readBigInt64LE();
  }
  bytes(n: number) {
    return new Uint8Array(this.take(n));
  }
  pubkey() {
    return pubkey(this.bytes(32));
  }
  string() {
    return this.take(this.u32()).toString("utf8");
  }
}

// ---------- JSON-RPC ----------
/** A transaction the cluster refused (preflight simulation or execution). */
export class TxError extends Error {
  readonly err: unknown;
  readonly logs: string[];
  constructor(err: unknown, logs: string[]) {
    super(`transaction failed: ${JSON.stringify(err)}`);
    this.err = err;
    this.logs = logs;
  }
}

/** The RPC endpoint could not be reached or answered with a non-transaction error. */
export class RpcError extends Error {}

export type AccountInfo = { owner: string; data: Uint8Array };
export type Simulation = { err: unknown; logs: string[]; accounts: (AccountInfo | null)[] | null };

export type Rpc = {
  getAccountData(address: Pubkey): Promise<Uint8Array | null>;
  /** Several accounts read at one slot. */
  getAccounts(addresses: Pubkey[]): Promise<{ slot: number; accounts: (AccountInfo | null)[] }>;
  /** Program accounts whose data starts with `prefix` at the given offsets. */
  findAccounts(programId: Pubkey, match: { offset: number; bytes: Uint8Array }[]): Promise<{ address: Pubkey; data: Uint8Array }[]>;
  latestBlockhash(): Promise<string>;
  /** Runs an UNSIGNED legacy message against cluster state; returns the post-state of `watch`. */
  simulate(message: Uint8Array, watch: Pubkey[], minContextSlot: number): Promise<Simulation>;
  /** Sends already signed bytes with preflight and waits for `confirmed`. */
  sendSigned(wire: Uint8Array, signature: string): Promise<string>;
  /** Oldest known successful signature that touched the address (the one that created it), or null. */
  firstSignature(address: Pubkey): Promise<string | null>;
  /** Signs and sends without the pay guard: only for owner-signed vault setup and revoke. Throws TxError if the program refuses. */
  sendAndConfirm(feePayer: Keypair, instructions: Instruction[], extraSigners?: Keypair[]): Promise<string>;
};

type RawAccount = { owner: string; data: [string, string] } | null;
const account = (a: RawAccount): AccountInfo | null => (a ? { owner: a.owner, data: new Uint8Array(Buffer.from(a.data[0], "base64")) } : null);

export function httpRpc(url: string, opts: { confirmTimeoutMs?: number } = {}): Rpc {
  let id = 0;
  async function call<T>(method: string, params: unknown[]): Promise<T> {
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new RpcError(`${method}: ${e instanceof Error ? e.message : String(e)}`);
    }
    const body = (await res.json().catch(() => null)) as { result?: T; error?: { code: number; message: string; data?: { err?: unknown; logs?: string[] } } } | null;
    if (!body) throw new RpcError(`${method}: HTTP ${res.status}`);
    if (body.error) {
      // -32002: preflight simulation failed; data carries the program error and logs.
      if (body.error.code === -32002 && body.error.data?.err) throw new TxError(body.error.data.err, body.error.data.logs ?? []);
      throw new RpcError(`${method}: ${body.error.message}`);
    }
    return body.result as T;
  }

  async function latestBlockhash() {
    const { value } = await call<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    return value.blockhash;
  }

  async function sendSigned(wire: Uint8Array, signature: string) {
    await call<string>("sendTransaction", [Buffer.from(wire).toString("base64"), { encoding: "base64", preflightCommitment: "confirmed" }]);
    const deadline = Date.now() + (opts.confirmTimeoutMs ?? 60_000);
    while (Date.now() < deadline) {
      const st = await call<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>("getSignatureStatuses", [[signature]]);
      const s = st.value[0];
      if (s?.err) throw new TxError(s.err, []);
      if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return signature;
      await new Promise((r) => setTimeout(r, 700));
    }
    throw new RpcError(`transaction ${signature} not confirmed in time (it may still land)`);
  }

  return {
    latestBlockhash,
    sendSigned,

    async getAccounts(addresses) {
      const r = await call<{ context: { slot: number }; value: RawAccount[] }>("getMultipleAccounts", [addresses.map((a) => a.base58), { encoding: "base64", commitment: "confirmed" }]);
      return { slot: r.context.slot, accounts: r.value.map(account) };
    },

    async findAccounts(programId, match) {
      const filters = match.map((m) => ({ memcmp: { offset: m.offset, bytes: b58encode(m.bytes) } }));
      const r = await call<{ pubkey: string; account: { data: [string, string] } }[]>("getProgramAccounts", [programId.base58, { encoding: "base64", commitment: "confirmed", filters }]);
      return r.map((x) => ({ address: pubkey(x.pubkey), data: new Uint8Array(Buffer.from(x.account.data[0], "base64")) }));
    },

    async simulate(message, watch, minContextSlot) {
      // Signature slots are zeroed: nothing has been signed yet. The blockhash is replaced only for the simulation.
      const signatures = message[0]!;
      const wire = Buffer.concat([Uint8Array.from(shortvec(signatures)), new Uint8Array(64 * signatures), message]);
      const r = await call<{ value: { err: unknown; logs: string[] | null; accounts: RawAccount[] | null } }>("simulateTransaction", [
        wire.toString("base64"),
        { encoding: "base64", commitment: "confirmed", sigVerify: false, replaceRecentBlockhash: true, minContextSlot, accounts: { encoding: "base64", addresses: watch.map((a) => a.base58) } },
      ]);
      return { err: r.value.err, logs: r.value.logs ?? [], accounts: r.value.accounts ? r.value.accounts.map(account) : null };
    },

    async getAccountData(address) {
      const r = await call<{ value: { data: [string, string] } | null }>("getAccountInfo", [address.base58, { encoding: "base64", commitment: "confirmed" }]);
      return r.value ? new Uint8Array(Buffer.from(r.value.data[0], "base64")) : null;
    },

    async firstSignature(address) {
      const r = await call<{ signature: string; err: unknown }[]>("getSignaturesForAddress", [address.base58, { limit: 1000, commitment: "confirmed" }]);
      return r.findLast((x) => !x.err)?.signature ?? null;
    },

    async sendAndConfirm(feePayer, instructions, extraSigners = []) {
      const { message, signers } = compileMessage(feePayer.publicKey, instructions, await latestBlockhash());
      const { wire, signature } = signTransaction(message, signers, [feePayer, ...extraSigners]);
      return sendSigned(wire, signature);
    },
  };
}
