// Configuration: public addresses from scripts/solana/devnet.json, private keys from local files
// (never in git). Without keys the adapter still starts, reports what is missing on /health and
// answers 503, so `pnpm dev` works on a machine that has no devnet keys.
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Category } from "@mandati/shared";
import { loadKeypair, pubkey, type Keypair, type Pubkey } from "./solana.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Known shops (same table as the Gateway's merchants.ts / docs/API.md). */
export const SHOP_CATEGORIES: Record<string, Category> = {
  "kutaisi-pharmacy": "pharmacy",
  "kutaisi-grocery": "grocery",
  "kutaisi-market": "other",
};

export type Merchant = { id: string; category: Category | undefined; wallet: Pubkey; tokenAccount: Pubkey };

export type Config = {
  rpcUrl: string;
  cluster: string;
  programId: Pubkey;
  mint: Pubkey;
  /** Vault owner. DEMO: the deployer key simulates Nino's wallet. */
  owner: Keypair;
  ownerToken: Pubkey;
  agent: Keypair;
  /** Gateway approval key: co-signs payments above the threshold, only after the Gateway shows an approved approval. */
  approver: Keypair;
  merchants: Map<string, Merchant>;
};

export type LoadResult = { ok: true; config: Config } | { ok: false; missing: string[] };

type DevnetJson = {
  cluster: string;
  programId: string;
  devgelMint: string;
  owner: { wallet: string; tokenAccount: string };
  agent: string;
  approver: string;
  merchants: Record<string, { wallet: string; tokenAccount: string }>;
};

/** Relative paths in env are resolved from the repo root (where .env lives). */
const fromRoot = (p: string) => (path.isAbsolute(p) ? p : path.join(ROOT, p));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): LoadResult {
  const missing: string[] = [];
  const rpcUrl = env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
  if (rpcUrl.includes("mainnet")) return { ok: false, missing: [`SOLANA_RPC_URL points at mainnet (${rpcUrl}); this adapter is devnet-only`] };

  const devnetFile = fromRoot(env.SOLANA_DEVNET_CONFIG || path.join("scripts", "solana", "devnet.json"));
  let pub: DevnetJson | undefined;
  if (existsSync(devnetFile)) pub = JSON.parse(readFileSync(devnetFile, "utf8")) as DevnetJson;
  else missing.push(`${devnetFile} (run scripts/solana/setup-devnet.sh)`);

  const keysDir = env.MANDATI_KEYS || path.join(os.homedir(), "mandati-keys");
  const keyFile = (envName: string, file: string) => {
    const set = env[envName];
    if (!set) return path.join(keysDir, file);
    const explicit = fromRoot(set);
    // Early copies of .env.example pointed at ./.keys/, which nothing creates. Do not let that line hide the real keys.
    if (path.normalize(set) !== path.join(".keys", file) || existsSync(explicit)) return explicit;
    console.warn(`[solana-adapter] ${envName}=${set} does not exist (old .env.example line); using ${path.join(keysDir, file)}`);
    return path.join(keysDir, file);
  };
  const load = (envName: string, file: string): Keypair | undefined => {
    const f = keyFile(envName, file);
    if (!existsSync(f)) {
      missing.push(`${envName} (${f})`);
      return undefined;
    }
    try {
      return loadKeypair(f);
    } catch {
      missing.push(`${envName} (${f} is not a readable Solana keypair file)`);
      return undefined;
    }
  };
  const owner = load("OWNER_KEYPAIR_PATH", "deployer.json");
  const agent = load("AGENT_KEYPAIR_PATH", "agent.json");
  const approver = load("APPROVER_KEYPAIR_PATH", "approver.json");
  if (!pub || !owner || !agent || !approver) return { ok: false, missing };

  // The keys must be the ones devnet.json was set up with, or every transaction would fail.
  const mismatch = (what: string, kp: Keypair, expected: string) => (kp.publicKey.base58 === expected ? [] : [`${what} key ${kp.publicKey.base58} != devnet.json ${expected}`]);
  const wrong = [...mismatch("owner", owner, pub.owner.wallet), ...mismatch("agent", agent, pub.agent), ...mismatch("approver", approver, pub.approver)];
  if (wrong.length) return { ok: false, missing: wrong };

  const merchants = new Map<string, Merchant>();
  for (const [id, m] of Object.entries(pub.merchants)) {
    merchants.set(id, { id, category: SHOP_CATEGORIES[id], wallet: pubkey(m.wallet), tokenAccount: pubkey(m.tokenAccount) });
  }
  return {
    ok: true,
    config: {
      rpcUrl,
      cluster: pub.cluster,
      programId: pubkey(env.MANDATE_VAULT_PROGRAM_ID || pub.programId),
      mint: pubkey(env.DEVGEL_MINT || pub.devgelMint),
      owner,
      ownerToken: pubkey(pub.owner.tokenAccount),
      agent,
      approver,
      merchants,
    },
  };
}
