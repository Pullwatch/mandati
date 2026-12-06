// Simulate-before-sign for `pay`. No key signs until (1) the exact message bytes decode to the one
// payment that was asked for and (2) a simulation of those bytes against cluster state moves exactly
// that amount from this vault to this shop. Any mismatch throws SignRefused and nothing is signed.
// The expected account layout is written out here from programs/mandate_vault (`Pay`) on purpose,
// instead of being taken from payIx(), so a builder bug cannot validate itself.
// Limit: steps that read the chain trust the RPC node; the byte checks (1) do not.
import {
  associatedTokenAddress,
  b58encode,
  pubkey,
  Reader,
  RpcError,
  samePubkey,
  signTransaction,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  type AccountInfo,
  type Keypair,
  type Pubkey,
  type Rpc,
} from "./solana.ts";
import { decodeReceipt, decodeVault, DISCRIMINATORS, receiptAddress, vaultAddress, type VaultState } from "./vault.ts";

export const COMPUTE_BUDGET_PROGRAM = pubkey("ComputeBudget111111111111111111111111111111");
export const MAX_COMPUTE_UNITS = 1_400_000;
/** Caps the priority fee the agent key can be made to pay (about 0.0014 SOL at the unit maximum). */
export const MAX_MICRO_LAMPORTS = 1_000_000n;

export type RefusalReason =
  | "MALFORMED_MESSAGE"
  | "UNEXPECTED_PROGRAM"
  | "UNEXPECTED_INSTRUCTION"
  | "WRONG_INSTRUCTION_DATA"
  | "WRONG_ORDER_ID"
  | "WRONG_AMOUNT"
  | "WRONG_SOURCE"
  | "WRONG_DESTINATION"
  | "WRONG_MINT"
  | "WRONG_ACCOUNT"
  | "UNEXPECTED_SIGNERS"
  | "UNEXPECTED_ACCOUNT"
  | "UNEXPECTED_WRITABLE"
  | "VAULT_STATE_MISMATCH"
  | "TOKEN_ACCOUNT_MISMATCH"
  | "SIMULATION_FAILED"
  | "SIMULATION_INCOMPLETE"
  | "BALANCE_DELTA_MISMATCH";

/** The adapter will not sign. `simulation` is set when the cluster itself refused the transaction. */
export class SignRefused extends Error {
  readonly reason: RefusalReason;
  readonly simulation: { err: unknown; logs: string[] } | undefined;
  constructor(reason: RefusalReason, detail: string, simulation?: { err: unknown; logs: string[] }) {
    super(`${reason}: ${detail}`);
    this.reason = reason;
    this.simulation = simulation;
  }
}

/** What the signed mandate and local config say the vault account must contain. */
export type ExpectedVault = {
  owner: Pubkey;
  mandateHash: string; // hex
  budget: number;
  stepUpAbove: number;
  expiresAt: number; // unix seconds
  /** The vault may list fewer shops than this, never one outside it. */
  merchants: Pubkey[];
};

export type ExpectedPay = {
  programId: Pubkey;
  mint: Pubkey;
  agent: Pubkey;
  /** null = this payment must go without the approver. */
  approver: Pubkey | null;
  /** The configured approver key, which the vault must name whether or not it signs now. */
  vaultApprover: Pubkey;
  merchantWallet: Pubkey;
  merchantToken: Pubkey;
  orderId: string;
  amount: number;
  vault: ExpectedVault;
};

type Decoded = {
  numSigners: number;
  keys: Pubkey[];
  writable: boolean[];
  instructions: { program: Pubkey; accounts: Pubkey[]; data: Uint8Array }[];
};

/** Strict parser for a legacy message: no versioned messages, bad indices, duplicates or trailing bytes. */
export function decodeMessage(message: Uint8Array): Decoded {
  const bad = (why: string): never => {
    throw new SignRefused("MALFORMED_MESSAGE", why);
  };
  let off = 0;
  const take = (n: number) => {
    if (off + n > message.length) bad("message too short");
    return message.subarray(off, (off += n));
  };
  const u8 = () => take(1)[0]!;
  const len = () => {
    let n = 0;
    for (let shift = 0; shift < 21; shift += 7) {
      const b = u8();
      n |= (b & 0x7f) << shift;
      if (!(b & 0x80)) return n;
    }
    return bad("length too long");
  };

  const numSigners = u8();
  if (numSigners & 0x80) bad("versioned message");
  const roSigned = u8();
  const roUnsigned = u8();
  const keys = Array.from({ length: len() }, () => pubkey(take(32)));
  if (numSigners < 1 || roSigned >= numSigners || numSigners + roUnsigned > keys.length) bad("impossible header");
  if (new Set(keys.map((k) => k.base58)).size !== keys.length) bad("duplicate account key");
  take(32); // recent blockhash
  const key = (i: number) => keys[i] ?? bad(`account index ${i} out of range`);
  const instructions = Array.from({ length: len() }, () => {
    const program = key(u8());
    const accounts = Array.from({ length: len() }, () => key(u8()));
    return { program, accounts, data: new Uint8Array(take(len())) };
  });
  if (off !== message.length) bad("trailing bytes");
  const writable = keys.map((_, i) => (i < numSigners ? i < numSigners - roSigned : i < keys.length - roUnsigned));
  return { numSigners, keys, writable, instructions };
}

function addresses(e: ExpectedPay) {
  const vault = vaultAddress(e.programId, Buffer.from(e.vault.mandateHash, "hex"));
  return { vault, vaultToken: associatedTokenAddress(vault, e.mint), receipt: receiptAddress(e.programId, vault, e.orderId) };
}

/** Step 1, offline: the bytes are exactly one `pay` for this order (plus bounded compute-budget settings). */
export function checkPayMessage(message: Uint8Array, e: ExpectedPay): void {
  const m = decodeMessage(message);
  const { vault, vaultToken, receipt } = addresses(e);
  const refuse = (reason: RefusalReason, detail: string): never => {
    throw new SignRefused(reason, detail);
  };

  let pay: Decoded["instructions"][number] | undefined;
  const budgetKinds = new Set<number>();
  for (const ix of m.instructions) {
    if (samePubkey(ix.program, COMPUTE_BUDGET_PROGRAM)) {
      const kind = ix.data[0]!;
      const data = Buffer.from(ix.data);
      const limit = kind === 2 && data.length === 5 && data.readUInt32LE(1) <= MAX_COMPUTE_UNITS;
      const price = kind === 3 && data.length === 9 && data.readBigUInt64LE(1) <= MAX_MICRO_LAMPORTS;
      if (ix.accounts.length || budgetKinds.has(kind) || !(limit || price)) refuse("UNEXPECTED_INSTRUCTION", "compute-budget instruction outside the allowed form");
      budgetKinds.add(kind);
    } else if (samePubkey(ix.program, e.programId)) {
      if (pay) refuse("UNEXPECTED_INSTRUCTION", "more than one mandate_vault instruction");
      pay = ix;
    } else if (samePubkey(ix.program, TOKEN_PROGRAM) || samePubkey(ix.program, SYSTEM_PROGRAM)) {
      // The program calls these itself (CPI); a top-level one would be a second, unrequested action.
      refuse("UNEXPECTED_INSTRUCTION", `top-level instruction for ${ix.program.base58}`);
    } else {
      refuse("UNEXPECTED_PROGRAM", `instruction for ${ix.program.base58}`);
    }
  }
  if (!pay) return refuse("UNEXPECTED_PROGRAM", `no instruction for the vault program ${e.programId.base58}`);

  let orderId: string;
  let amount: bigint;
  try {
    const r = new Reader(pay.data);
    if (!DISCRIMINATORS.pay.every((b, i) => pay.data[i] === b)) throw new Error("not pay");
    r.bytes(8);
    orderId = r.string();
    amount = r.u64();
  } catch {
    return refuse("WRONG_INSTRUCTION_DATA", "instruction data is not a pay(order_id, amount) call");
  }
  if (pay.data.length !== 8 + 4 + Buffer.byteLength(orderId) + 8) refuse("WRONG_INSTRUCTION_DATA", "unexpected bytes after pay arguments");
  if (orderId !== e.orderId) refuse("WRONG_ORDER_ID", `transaction pays order ${orderId}, expected ${e.orderId}`);
  if (amount !== BigInt(e.amount)) refuse("WRONG_AMOUNT", `transaction pays ${amount} tetri, expected ${e.amount}`);

  // Account order of `Pay` in programs/mandate_vault/src/lib.rs. An absent optional approver is the program id.
  const layout: [string, Pubkey, RefusalReason][] = [
    ["agent", e.agent, "WRONG_ACCOUNT"],
    ["approver", e.approver ?? e.programId, "UNEXPECTED_SIGNERS"],
    ["vault", vault, "WRONG_SOURCE"],
    ["vault_token", vaultToken, "WRONG_SOURCE"],
    ["merchant_token", e.merchantToken, "WRONG_DESTINATION"],
    ["mint", e.mint, "WRONG_MINT"],
    ["receipt", receipt, "WRONG_ACCOUNT"],
    ["token_program", TOKEN_PROGRAM, "UNEXPECTED_PROGRAM"],
    ["system_program", SYSTEM_PROGRAM, "UNEXPECTED_PROGRAM"],
  ];
  if (pay.accounts.length !== layout.length) refuse("WRONG_ACCOUNT", `pay has ${pay.accounts.length} accounts, expected ${layout.length}`);
  layout.forEach(([name, want, reason], i) => {
    if (!samePubkey(pay.accounts[i]!, want)) refuse(reason, `${name} is ${pay.accounts[i]!.base58}, expected ${want.base58}`);
  });

  const signers = [e.agent, ...(e.approver ? [e.approver] : [])].map((k) => k.base58);
  const actual = m.keys.slice(0, m.numSigners).map((k) => k.base58);
  if (actual.join() !== signers.join()) refuse("UNEXPECTED_SIGNERS", `signers are ${actual.join(",")}, expected ${signers.join(",")} (agent pays the fee)`);

  const allowed = new Set([...layout.map(([, k]) => k.base58), e.programId.base58, ...(budgetKinds.size ? [COMPUTE_BUDGET_PROGRAM.base58] : [])]);
  const extra = m.keys.find((k) => !allowed.has(k.base58));
  if (extra) refuse("UNEXPECTED_ACCOUNT", `message lists ${extra.base58}`);

  // The agent is writable because it pays the fee and the receipt rent.
  const writable = new Set([e.agent, vault, vaultToken, e.merchantToken, receipt].map((k) => k.base58));
  m.keys.forEach((k, i) => {
    if (m.writable[i] !== writable.has(k.base58)) refuse("UNEXPECTED_WRITABLE", `${k.base58} is ${m.writable[i] ? "writable" : "read-only"}`);
  });
}

function tokenAccount(info: AccountInfo | null | undefined, what: string, mint: Pubkey, owner: Pubkey): bigint {
  // SPL token account: mint (32), owner (32), amount (u64 LE), ... 165 bytes.
  if (!info || info.owner !== TOKEN_PROGRAM.base58 || info.data.length !== 165) throw new SignRefused("TOKEN_ACCOUNT_MISMATCH", `${what} is not a token account`);
  const r = new Reader(info.data);
  if (b58encode(r.bytes(32)) !== mint.base58) throw new SignRefused("TOKEN_ACCOUNT_MISMATCH", `${what} holds another mint`);
  if (b58encode(r.bytes(32)) !== owner.base58) throw new SignRefused("TOKEN_ACCOUNT_MISMATCH", `${what} belongs to another owner`);
  return r.u64();
}

function vaultState(info: AccountInfo | null | undefined, e: ExpectedPay): VaultState {
  const fail = (why: string): never => {
    throw new SignRefused("VAULT_STATE_MISMATCH", why);
  };
  if (!info || info.owner !== e.programId.base58) return fail("vault account is missing or not owned by mandate_vault");
  const v = decodeVault(info.data);
  const wrong = vaultDifferences(v, e);
  if (wrong.length) fail(`vault differs from the signed mandate / local keys: ${wrong.join(", ")}`);
  return v;
}

export type VaultExpectation = Pick<ExpectedPay, "mint" | "agent" | "vaultApprover" | "vault">;

/** Names of the fields in which an on-chain vault is not the one the signed mandate and local keys describe. */
export function vaultDifferences(v: VaultState, e: VaultExpectation): string[] {
  // The vault PDA is seeded by the mandate hash only, so whoever creates it first picks these fields.
  const want = e.vault;
  return [
    v.owner.base58 !== want.owner.base58 && "owner",
    v.agent.base58 !== e.agent.base58 && "agent",
    v.approver.base58 !== e.vaultApprover.base58 && "approver",
    v.mint.base58 !== e.mint.base58 && "mint",
    v.mandateHash !== want.mandateHash && "mandate hash",
    v.budget !== want.budget && "budget",
    v.stepUpAbove !== want.stepUpAbove && "approval threshold",
    v.expiresAt !== want.expiresAt && "expiry",
    v.merchants.some((m) => !want.merchants.some((w) => samePubkey(w, m))) && "merchant list",
  ].filter((x): x is string => !!x);
}

/** Steps 2 and 3: read current state, simulate the unsigned bytes, compare what would change. */
async function checkSimulation(rpc: Rpc, message: Uint8Array, e: ExpectedPay): Promise<void> {
  const { vault, vaultToken, receipt } = addresses(e);
  const watched = [vault, vaultToken, e.merchantToken, receipt];
  const before = await rpc.getAccounts(watched);
  const vaultBefore = vaultState(before.accounts[0], e);
  const sourceBefore = tokenAccount(before.accounts[1], "vault token account", e.mint, vault);
  const destBefore = tokenAccount(before.accounts[2], "merchant token account", e.mint, e.merchantWallet);

  const sim = await rpc.simulate(Uint8Array.from(message), watched, before.slot);
  if (sim.err !== null) throw new SignRefused("SIMULATION_FAILED", JSON.stringify(sim.err), { err: sim.err, logs: sim.logs });
  if (!sim.accounts || sim.accounts.length !== watched.length || sim.accounts.some((a) => !a))
    throw new SignRefused("SIMULATION_INCOMPLETE", "simulation did not return the post-state of the watched accounts");

  const vaultAfter = vaultState(sim.accounts[0], e);
  const sent = sourceBefore - tokenAccount(sim.accounts[1], "vault token account", e.mint, vault);
  const received = tokenAccount(sim.accounts[2], "merchant token account", e.mint, e.merchantWallet) - destBefore;
  const spent = vaultAfter.spent - vaultBefore.spent;
  const amount = BigInt(e.amount);
  if (sent !== amount || received !== amount || spent !== e.amount)
    throw new SignRefused("BALANCE_DELTA_MISMATCH", `expected ${amount} tetri: vault sends ${sent}, shop receives ${received}, spent grows ${spent}`);

  const info = sim.accounts[3]!;
  const r = info.owner === e.programId.base58 ? decodeReceipt(info.data) : null;
  if (!r || r.vault.base58 !== vault.base58 || r.orderId !== e.orderId || r.amount !== e.amount || r.merchant.base58 !== e.merchantWallet.base58 || r.approved !== !!e.approver)
    throw new SignRefused("SIMULATION_INCOMPLETE", "the simulated receipt does not describe this payment");
}

/**
 * The only way a `pay` gets signed. `keypairs` are used after every check has passed.
 * A balance mismatch or RPC hiccup is re-read once (another payment to the same shop can land
 * between the read and the simulation); a second failure refuses.
 */
export async function signCheckedPay(rpc: Rpc, message: Uint8Array, expected: ExpectedPay, keypairs: Keypair[]) {
  const frozen = Uint8Array.from(message);
  checkPayMessage(frozen, expected);
  try {
    await checkSimulation(rpc, frozen, expected);
  } catch (e) {
    if (!(e instanceof RpcError || (e instanceof SignRefused && e.reason === "BALANCE_DELTA_MISMATCH"))) throw e;
    await checkSimulation(rpc, frozen, expected);
  }
  const signers = decodeMessage(frozen).keys.slice(0, expected.approver ? 2 : 1);
  return signTransaction(frozen, signers, keypairs);
}
