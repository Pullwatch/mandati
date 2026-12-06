// Re-runnable devnet setup with YOUR OWN keys (Windows and Linux, no Solana CLI needed).
//   node scripts/solana/setup-own-devnet.ts
// Creates only what is missing: keys under .keys/devnet (gitignored), devnet SOL from the faucet,
// an own 2-decimal TEST mint (NOT DEVGEL: that mint's authority is Luka's), token accounts and
// test tokens. Writes public addresses to scripts/solana/devnet.koiafk.json.
// The deployed mandate_vault program is only called, never redeployed.
import "./rpc-retry.ts";
import { writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { associatedTokenAddress, ATA_PROGRAM, httpRpc, SYSTEM_PROGRAM, TOKEN_PROGRAM, Writer, type Instruction, type Keypair, type Pubkey } from "../../services/solana-adapter/src/solana.ts";
import { assertDevnet, balance, ensureKey, explorer, PROGRAM_ID, PUBLIC_FILE, RPC_URL, rpcCall, sleep } from "./own-lib.ts";

const SOL = 1_000_000_000;
const MINT_SPACE = 82;
const OWNER_TOKENS = 10_000_000; // 100,000.00 test GEL in tetri
const MIN_OWNER = 0.3 * SOL;
const AGENT_TARGET = 0.1 * SOL;

const rpc = httpRpc(RPC_URL);

const transferIx = (from: Pubkey, to: Pubkey, lamports: number): Instruction => ({
  programId: SYSTEM_PROGRAM,
  keys: [
    { pubkey: from, isSigner: true, isWritable: true },
    { pubkey: to, isSigner: false, isWritable: true },
  ],
  data: new Writer().u32(2).u64(lamports).done(),
});

const createAtaIx = (payer: Pubkey, owner: Pubkey, mint: Pubkey): Instruction => ({
  programId: ATA_PROGRAM,
  keys: [
    { pubkey: payer, isSigner: true, isWritable: true },
    { pubkey: associatedTokenAddress(owner, mint), isSigner: false, isWritable: true },
    { pubkey: owner, isSigner: false, isWritable: false },
    { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: SYSTEM_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
  ],
  data: Uint8Array.of(1), // CreateIdempotent
});

export async function createMint(payer: Keypair, mint: Keypair, authority: Pubkey): Promise<string> {
  const rent = await rpcCall<number>("getMinimumBalanceForRentExemption", [MINT_SPACE]);
  return rpc.sendAndConfirm(
    payer,
    [
      {
        programId: SYSTEM_PROGRAM,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: mint.publicKey, isSigner: true, isWritable: true },
        ],
        data: new Writer().u32(0).u64(rent).u64(MINT_SPACE).raw(TOKEN_PROGRAM.bytes).done(),
      },
      // InitializeMint2: decimals 2, mint authority, no freeze authority.
      { programId: TOKEN_PROGRAM, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }], data: new Writer().u8(20).u8(2).raw(authority.bytes).u8(0).done() },
    ],
    [mint],
  );
}

export async function fundTokens(payer: Keypair, mint: Pubkey, owner: Pubkey, amount: number): Promise<string> {
  const ata = associatedTokenAddress(owner, mint);
  const ixs: Instruction[] = [createAtaIx(payer.publicKey, owner, mint)];
  if (amount > 0) {
    ixs.push({
      programId: TOKEN_PROGRAM,
      keys: [
        { pubkey: mint, isSigner: false, isWritable: true },
        { pubkey: ata, isSigner: false, isWritable: true },
        { pubkey: payer.publicKey, isSigner: true, isWritable: false },
      ],
      data: new Writer().u8(7).u64(amount).done(),
    });
  }
  return rpc.sendAndConfirm(payer, ixs);
}

export const sendSol = (from: Keypair, to: Pubkey, lamports: number) => rpc.sendAndConfirm(from, [transferIx(from.publicKey, to, lamports)]);

async function airdrop(to: Pubkey): Promise<boolean> {
  for (const [i, amount] of [2, 1, 1, 0.5, 0.5].entries()) {
    try {
      const sig = await rpcCall<string>("requestAirdrop", [to.base58, amount * SOL], 1);
      for (let n = 0; n < 40; n++) {
        await sleep(1000);
        if ((await balance(to.base58)) >= MIN_OWNER) {
          console.log(`  airdrop of ${amount} SOL arrived  ${explorer("tx", sig)}`);
          return true;
        }
      }
      console.log("  airdrop accepted but not credited within 40 s");
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      console.log(`  airdrop ${amount} SOL refused: ${why}`);
      if (why.includes("HTTP 410")) return false; // faucet closed on this RPC: retrying cannot help
    }
    await sleep(5000 * (i + 1));
  }
  return false;
}

async function main(): Promise<number> {
  await assertDevnet();
  const owner = ensureKey("deployer"); // file name the adapter expects; this key deploys nothing
  const agent = ensureKey("agent");
  const approver = ensureKey("approver");
  const mint = ensureKey("test-mint");
  const shops = { "kutaisi-pharmacy": ensureKey("merchant-pharmacy"), "kutaisi-grocery": ensureKey("merchant-grocery"), "kutaisi-market": ensureKey("merchant-market") };

  console.log("keys in .keys/devnet (gitignored). Public keys:");
  console.log(`  owner (simulated Nino, test mint authority)  ${owner.publicKey.base58}`);
  console.log(`  agent                                        ${agent.publicKey.base58}`);
  console.log(`  approver                                     ${approver.publicKey.base58}`);
  console.log(`  koiafk TEST mint (not DEVGEL)                ${mint.publicKey.base58}`);

  let have = await balance(owner.publicKey.base58);
  console.log(`owner balance: ${have / SOL} SOL`);
  const agentHas = await balance(agent.publicKey.base58);
  const funded = agentHas >= AGENT_TARGET / 2; // a re-run only needs rent for what is still missing
  if (have < (funded ? 0.08 * SOL : MIN_OWNER)) {
    if (!(await airdrop(owner.publicKey))) {
      console.error(`\nFAUCET REFUSED. Nothing else was created. Fund this PUBLIC key with at least 0.5 devnet SOL, then run this script again:`);
      console.error(`  ${owner.publicKey.base58}`);
      console.error(`  web faucet: https://faucet.solana.com  (choose devnet; signing in with GitHub raises the limit)`);
      return 2;
    }
    have = await balance(owner.publicKey.base58);
  }

  if (!funded) console.log(`SOL to agent (fees, receipt rent)  ${explorer("tx", await sendSol(owner, agent.publicKey, AGENT_TARGET - agentHas))}`);

  if (!(await rpc.getAccountData(mint.publicKey))) console.log(`created koiafk TEST mint  ${explorer("tx", await createMint(owner, mint, owner.publicKey))}`);
  else console.log("koiafk TEST mint exists");

  const ownerAta = associatedTokenAddress(owner.publicKey, mint.publicKey);
  const ownerData = await rpc.getAccountData(ownerAta);
  const ownerTokens = ownerData ? Number(Buffer.from(ownerData).readBigUInt64LE(64)) : 0;
  if (ownerTokens < OWNER_TOKENS / 2) console.log(`minted test tokens to owner  ${explorer("tx", await fundTokens(owner, mint.publicKey, owner.publicKey, OWNER_TOKENS - ownerTokens))}`);
  for (const [id, kp] of Object.entries(shops)) {
    if (!(await rpc.getAccountData(associatedTokenAddress(kp.publicKey, mint.publicKey)))) console.log(`token account for ${id}  ${explorer("tx", await fundTokens(owner, mint.publicKey, kp.publicKey, 0))}`);
  }

  const program = await rpcCall<{ value: { executable: boolean } | null }>("getAccountInfo", [PROGRAM_ID, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]);
  if (!program.value?.executable) throw new Error(`program ${PROGRAM_ID} is not deployed on devnet`);

  const merchants = Object.fromEntries(Object.entries(shops).map(([id, kp]) => [id, { wallet: kp.publicKey.base58, tokenAccount: associatedTokenAddress(kp.publicKey, mint.publicKey).base58 }]));
  const pub = {
    note: "koiafk's OWN devnet setup. The mint below is a koiafk TEST mint, not DEVGEL. Public addresses only; keys are in .keys/devnet.",
    cluster: "devnet",
    programId: PROGRAM_ID,
    devgelMint: mint.publicKey.base58,
    devgelDecimals: 2,
    owner: { wallet: owner.publicKey.base58, tokenAccount: ownerAta.base58, note: "simulates Nino's wallet; mint authority of the koiafk test mint" },
    agent: agent.publicKey.base58,
    approver: approver.publicKey.base58,
    merchants,
  };
  writeFileSync(PUBLIC_FILE, JSON.stringify(pub, null, 2) + "\n");
  console.log(`wrote scripts/solana/devnet.koiafk.json\nowner now has ${(await balance(owner.publicKey.base58)) / SOL} SOL. Done.`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main());
