// Starts Next.js for apps/web bound to HOST (default 127.0.0.1), with HOST read from the root .env too.
//   node scripts/dev/web.mjs dev|start
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const envFile = path.join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const mode = process.argv[2] === "start" ? "start" : "dev";
const host = process.env.HOST?.trim() || "127.0.0.1";
const next = path.join(root, "apps", "web", "node_modules", "next", "dist", "bin", "next");
if (!existsSync(next)) {
  console.error("Next.js is not installed. Run: pnpm install");
  process.exit(1);
}
const child = spawn(process.execPath, [next, mode, "-p", "3000", "-H", host], { cwd: path.join(root, "apps", "web"), stdio: "inherit" });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 1));
