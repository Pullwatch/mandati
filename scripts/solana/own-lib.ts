// Shared by the "own devnet keys" scripts. Lets a second developer run the already deployed
// mandate_vault with their own keys and their own test mint. Devnet only. Key material stays in
// the gitignored .keys/devnet folder and is never printed.
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { keypairFromSeed, loadKeypair, type Keypair } from "../../services/solana-adapter/src/solana.ts";

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const KEYS = path.join(ROOT, ".keys", "devnet");
export const PUBLIC_FILE = path.join(ROOT, "scripts", "solana", "devnet.koiafk.json");
/** The program Luka deployed. These scripts only call it. */
export const PROGRAM_ID = "7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp";
export const RPC_URL = process.env.SOLANA_RPC_URL?.trim() || "https://api.devnet.solana.com";
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const explorer = (kind: "tx" | "address", id: string) => `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;

/** Loads .keys/devnet/<name>.json, creating it first if missing. Never overwrites, never prints the secret. */
export function ensureKey(name: string): Keypair {
  const file = path.join(KEYS, `${name}.json`);
  if (!existsSync(file)) {
    mkdirSync(KEYS, { recursive: true });
    const jwk = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" }) as { d: string; x: string };
    const bytes = [...Buffer.from(jwk.d, "base64url"), ...Buffer.from(jwk.x, "base64url")];
    writeFileSync(file, JSON.stringify(bytes), { flag: "wx", mode: 0o600 });
    keypairFromSeed(Uint8Array.from(bytes.slice(0, 32)), Uint8Array.from(bytes.slice(32)));
  }
  return loadKeypair(file);
}

/** JSON-RPC with backoff on rate limits and network errors. */
export async function rpcCall<T>(method: string, params: unknown[], attempts = 6): Promise<T> {
  let last = "";
  for (let i = 0; i < attempts; i++) {
    if (i) await sleep(Math.min(1000 * 2 ** i, 20_000));
    try {
      const res = await fetch(RPC_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = (await res.json().catch(() => null)) as { result?: T; error?: { message: string } } | null;
      if (body && !body.error) return body.result as T;
      last = `HTTP ${res.status} ${body?.error?.message ?? ""}`.trim();
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
  }
  throw new Error(`${method} failed after ${attempts} attempts: ${last}`);
}

/** Refuses anything that is not the public devnet chain, whatever the URL is called. */
export async function assertDevnet(): Promise<void> {
  const genesis = await rpcCall<string>("getGenesisHash", []);
  if (genesis !== DEVNET_GENESIS) throw new Error("SOLANA_RPC_URL is not Solana devnet; refusing to continue");
}

export const balance = async (address: string) => (await rpcCall<{ value: number }>("getBalance", [address, { commitment: "confirmed" }])).value;

/** Environment that points every Mandati service at the own keys and mint. Real env variables beat .env. */
export function ownEnv(mint: string): Record<string, string> {
  return {
    MANDATI_KEYS: KEYS,
    OWNER_KEYPAIR_PATH: path.join(KEYS, "deployer.json"),
    AGENT_KEYPAIR_PATH: path.join(KEYS, "agent.json"),
    APPROVER_KEYPAIR_PATH: path.join(KEYS, "approver.json"),
    SOLANA_DEVNET_CONFIG: PUBLIC_FILE,
    DEVGEL_MINT: mint,
    MANDATE_VAULT_PROGRAM_ID: PROGRAM_ID,
    SOLANA_RPC_URL: RPC_URL,
  };
}
