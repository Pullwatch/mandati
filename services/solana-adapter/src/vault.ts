// mandate_vault program binding, hand-written from programs/mandate_vault (IDL discriminators
// are pinned here and checked against target/idl/mandate_vault.json by the tests when it exists).
import {
  ATA_PROGRAM,
  associatedTokenAddress,
  findProgramAddress,
  Reader,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  Writer,
  type Instruction,
  type Pubkey,
} from "./solana.ts";

export const DISCRIMINATORS = {
  create_vault: [29, 237, 247, 208, 193, 82, 54, 135],
  pay: [119, 18, 216, 65, 192, 117, 122, 220],
  revoke: [170, 23, 31, 34, 133, 173, 93, 242],
  Vault: [211, 8, 232, 43, 2, 152, 117, 119],
  Receipt: [39, 154, 73, 106, 80, 102, 145, 153],
} as const;

export const MAX_ID_LEN = 32;
export const MAX_MERCHANTS = 8;

/** programs/mandate_vault/src/error.rs, in order (Anchor numbers them from 6000). */
export const PROGRAM_ERRORS = [
  "Revoked",
  "Expired",
  "BudgetExceeded",
  "MerchantNotAllowed",
  "ApprovalRequired",
  "WrongApprover",
  "InvalidAmount",
  "InvalidOrderId",
  "InvalidMandateId",
  "InvalidExpiry",
  "InvalidThreshold",
  "InvalidMerchants",
  "WrongDecimals",
  "Overflow",
] as const;

/** Turns a transaction error ({ InstructionError: [i, { Custom: n }] }) into a readable program error name. */
export function programErrorName(err: unknown, logs: string[] = []): string {
  const ie = (err as { InstructionError?: [number, unknown] })?.InstructionError;
  const custom = (ie?.[1] as { Custom?: number } | undefined)?.Custom;
  if (typeof custom === "number") {
    if (custom >= 6000 && custom < 6000 + PROGRAM_ERRORS.length) return PROGRAM_ERRORS[custom - 6000]!;
    if (logs.some((l) => l.includes("already in use"))) return "AccountAlreadyExists";
    if (logs.some((l) => l.includes("insufficient funds"))) return "InsufficientFunds";
    return `Custom(${custom})`;
  }
  if (typeof ie?.[1] === "string") return ie[1];
  return typeof err === "string" ? err : JSON.stringify(err);
}

export const vaultAddress = (programId: Pubkey, mandateHash: Uint8Array) => findProgramAddress([Buffer.from("vault"), mandateHash], programId).address;

export const receiptAddress = (programId: Pubkey, vault: Pubkey, orderId: string) =>
  findProgramAddress([Buffer.from("receipt"), vault.bytes, Buffer.from(orderId, "utf8")], programId).address;

export type CreateVaultArgs = {
  mandateHash: Uint8Array;
  mandateId: string;
  budget: number;
  stepUpAbove: number;
  expiresAt: number; // unix seconds
  agent: Pubkey;
  approver: Pubkey;
  merchants: Pubkey[];
};

export function createVaultIx(p: { programId: Pubkey; owner: Pubkey; mint: Pubkey; ownerToken: Pubkey; args: CreateVaultArgs }): Instruction {
  const a = p.args;
  const vault = vaultAddress(p.programId, a.mandateHash);
  const w = new Writer().raw(DISCRIMINATORS.create_vault).raw(a.mandateHash).string(a.mandateId).u64(a.budget).u64(a.stepUpAbove).i64(a.expiresAt);
  w.raw(a.agent.bytes).raw(a.approver.bytes).u32(a.merchants.length);
  for (const m of a.merchants) w.raw(m.bytes);
  return {
    programId: p.programId,
    keys: [
      { pubkey: p.owner, isSigner: true, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: p.mint, isSigner: false, isWritable: false },
      { pubkey: p.ownerToken, isSigner: false, isWritable: true },
      { pubkey: associatedTokenAddress(vault, p.mint), isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: ATA_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: SYSTEM_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: w.done(),
  };
}

/** `approver` null = no co-signature (Anchor's optional account is passed as the program id). */
export function payIx(p: { programId: Pubkey; agent: Pubkey; approver: Pubkey | null; vault: Pubkey; mint: Pubkey; merchantToken: Pubkey; orderId: string; amount: number }): Instruction {
  return {
    programId: p.programId,
    keys: [
      { pubkey: p.agent, isSigner: true, isWritable: true },
      p.approver ? { pubkey: p.approver, isSigner: true, isWritable: false } : { pubkey: p.programId, isSigner: false, isWritable: false },
      { pubkey: p.vault, isSigner: false, isWritable: true },
      { pubkey: associatedTokenAddress(p.vault, p.mint), isSigner: false, isWritable: true },
      { pubkey: p.merchantToken, isSigner: false, isWritable: true },
      { pubkey: p.mint, isSigner: false, isWritable: false },
      { pubkey: receiptAddress(p.programId, p.vault, p.orderId), isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: SYSTEM_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: new Writer().raw(DISCRIMINATORS.pay).string(p.orderId).u64(p.amount).done(),
  };
}

export function revokeIx(p: { programId: Pubkey; owner: Pubkey; vault: Pubkey; mint: Pubkey; ownerToken: Pubkey }): Instruction {
  return {
    programId: p.programId,
    keys: [
      { pubkey: p.owner, isSigner: true, isWritable: false },
      { pubkey: p.vault, isSigner: false, isWritable: true },
      { pubkey: associatedTokenAddress(p.vault, p.mint), isSigner: false, isWritable: true },
      { pubkey: p.ownerToken, isSigner: false, isWritable: true },
      { pubkey: p.mint, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.from(DISCRIMINATORS.revoke),
  };
}

function checkDiscriminator(r: Reader, expected: readonly number[], what: string) {
  const d = r.bytes(8);
  if (!expected.every((b, i) => d[i] === b)) throw new Error(`account is not a ${what}`);
}

export type VaultState = {
  owner: Pubkey;
  agent: Pubkey;
  approver: Pubkey;
  mint: Pubkey;
  mandateHash: string; // hex
  mandateId: string;
  budget: number;
  spent: number;
  stepUpAbove: number;
  expiresAt: number; // unix seconds
  revoked: boolean;
  merchants: Pubkey[];
};

export function decodeVault(data: Uint8Array): VaultState {
  const r = new Reader(data);
  checkDiscriminator(r, DISCRIMINATORS.Vault, "Vault");
  const owner = r.pubkey();
  const agent = r.pubkey();
  const approver = r.pubkey();
  const mint = r.pubkey();
  const mandateHash = Buffer.from(r.bytes(32)).toString("hex");
  const mandateId = r.string();
  const budget = Number(r.u64());
  const spent = Number(r.u64());
  const stepUpAbove = Number(r.u64());
  const expiresAt = Number(r.i64());
  const revoked = r.u8() === 1;
  const n = r.u32();
  const merchants = Array.from({ length: n }, () => r.pubkey());
  return { owner, agent, approver, mint, mandateHash, mandateId, budget, spent, stepUpAbove, expiresAt, revoked, merchants };
}

export type ReceiptState = { vault: Pubkey; orderId: string; merchant: Pubkey; amount: number; paidAt: number; approved: boolean };

export function decodeReceipt(data: Uint8Array): ReceiptState {
  const r = new Reader(data);
  checkDiscriminator(r, DISCRIMINATORS.Receipt, "Receipt");
  return { vault: r.pubkey(), orderId: r.string(), merchant: r.pubkey(), amount: Number(r.u64()), paidAt: Number(r.i64()), approved: r.u8() === 1 };
}
