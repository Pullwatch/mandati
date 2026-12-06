// Runs a command with your own devnet keys and test mint (after scripts/solana/setup-own-devnet.ts):
//   node scripts/solana/own-env.ts pnpm verify --require-devnet
//   node scripts/solana/own-env.ts pnpm dev
// Only sets environment variables (they win over .env). Reads no key material.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import { ownEnv, PUBLIC_FILE } from "./own-lib.ts";

const command = process.argv.slice(2);
if (!command.length) {
  console.error("usage: node scripts/solana/own-env.ts <command> [args...]");
  process.exit(1);
}
const { devgelMint } = JSON.parse(readFileSync(PUBLIC_FILE, "utf8")) as { devgelMint: string };
console.log(`[own-env] own devnet keys; koiafk TEST mint ${devgelMint} (not DEVGEL)`);
const quoted = command.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ");
const child = spawn(quoted, { stdio: "inherit", shell: true, env: { ...process.env, ...ownEnv(devgelMint) } });
child.on("exit", (code) => process.exit(code ?? 1));
