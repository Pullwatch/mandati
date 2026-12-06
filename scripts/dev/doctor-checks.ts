// The checks behind `pnpm doctor`. Prints names and paths, never values from .env or key files.
//   pnpm doctor                    devnet keys and RPC are optional (the Solana rail is then off)
//   pnpm doctor --require-devnet   they must be there (use this on the machine that submits)
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { loadConfig } from "../../services/solana-adapter/src/config.ts";
import { ALL_PORTS, ENV_FILE, LONG_ROOT, ROOT, STATE_FILE, bindHost, busyPorts, color, effectiveEnv, readEnvFile, safeUrl } from "./lib.ts";

export type Status = "PASS" | "FAIL" | "OPTIONAL";
export type Check = { name: string; status: Status; detail: string; fix?: string };

const exec = promisify(execFile);

/** Optional settings and what happens without them. */
export const OPTIONAL_ENV: [names: string[], without: string][] = [
  [["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"], "approvals run in mock mode (POST :4600/dev/press)"],
  [["APPROVER_TOKEN"], "anyone who can reach :4000 can decide approvals"],
  [["LLM_BASE_URL", "LLM_API_KEY", "EXTRACTOR_MODEL", "PLANNER_MODEL"], "the agent uses rules, no LLM"],
  [["EXTRACTOR", "PLANNER"], "both default to rules"],
  [["SOLANA_RPC_URL"], "the public devnet RPC is used"],
  [["HOST"], "services listen on 127.0.0.1 only"],
  [["TBC_MODE"], "the bank adapter runs against the MOCK simulator"],
];

export function pinnedPnpm(): string | null {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { packageManager?: string };
  return /^pnpm@(\d+\.\d+\.\d+)/.exec(pkg.packageManager ?? "")?.[1] ?? null;
}

async function pnpmVersion(): Promise<string | null> {
  const fromRun = /^pnpm\/(\d+\.\d+\.\d+)/.exec(process.env.npm_config_user_agent ?? "")?.[1];
  if (fromRun) return fromRun;
  try {
    // On Windows pnpm is a .cmd shim, which needs a shell.
    const { stdout } = await exec("pnpm --version", { shell: true, cwd: ROOT, timeout: 20_000 } as never);
    return String(stdout).trim() || null;
  } catch {
    return null;
  }
}

export function checkPnpm(found: string | null, pinned: string | null): Check {
  const fix = `npm install -g pnpm@${pinned ?? "latest"}`;
  if (!found) return { name: "pnpm", status: "FAIL", detail: "not found", fix };
  const major = Number(found.split(".")[0]);
  const wanted = Number((pinned ?? "9").split(".")[0]);
  if (major !== wanted) return { name: "pnpm", status: "FAIL", detail: `${found}, package.json pins ${pinned}`, fix };
  return { name: "pnpm", status: "PASS", detail: found === pinned ? found : `${found} (pinned: ${pinned})` };
}

async function rpcCheck(url: string, required: boolean): Promise<Check> {
  const shown = safeUrl(url);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json()) as { result?: string; error?: { message?: string } };
    if (body.result === "ok") return { name: "devnet RPC", status: "PASS", detail: `${shown} is healthy` };
    return { name: "devnet RPC", status: required ? "FAIL" : "OPTIONAL", detail: `${shown} answered HTTP ${res.status} without "ok"`, fix: "try again in a minute, or set SOLANA_RPC_URL in .env to another devnet RPC" };
  } catch {
    return { name: "devnet RPC", status: required ? "FAIL" : "OPTIONAL", detail: `${shown} is not reachable`, fix: "check the internet connection, or set SOLANA_RPC_URL in .env to another devnet RPC" };
  }
}

export async function runChecks(requireDevnet: boolean): Promise<Check[]> {
  const checks: Check[] = [];
  checks.push({ name: "node", status: "PASS", detail: process.versions.node });
  checks.push(checkPnpm(await pnpmVersion(), pinnedPnpm()));

  checks.push(
    process.platform === "win32" && ROOT.length > LONG_ROOT
      ? { name: "clone path", status: "FAIL", detail: `${ROOT.length} characters; pnpm test and pnpm build exceed Windows' 260 character limit here`, fix: "move the clone to a short folder such as C:\\dev\\mandati and run pnpm install there" }
      : { name: "clone path", status: "PASS", detail: `${ROOT.length} characters` },
  );

  const installed = ["apps/web/node_modules/next", "services/gateway/node_modules/hono"].every((p) => existsSync(path.join(ROOT, p)));
  checks.push(installed ? { name: "dependencies", status: "PASS", detail: "installed" } : { name: "dependencies", status: "FAIL", detail: "not installed", fix: "pnpm install" });

  const env = effectiveEnv();
  const busy = await busyPorts(bindHost(env));
  const ours = existsSync(STATE_FILE);
  for (const port of ALL_PORTS) {
    if (!busy.includes(port)) checks.push({ name: `port ${port}`, status: "PASS", detail: "free" });
    else {
      const find = process.platform === "win32" ? `netstat -ano | findstr :${port}  then  taskkill /T /F /PID <pid>` : `lsof -i :${port}  then  kill <pid>`;
      checks.push({ name: `port ${port}`, status: "FAIL", detail: ours ? "in use (a Mandati stack is recorded as running)" : "in use", fix: ours ? "pnpm dev:stop" : `pnpm dev:stop; if it stays busy: ${find}` });
    }
  }

  const hasEnv = existsSync(ENV_FILE);
  const makeEnv = process.platform === "win32" ? "New-Item .env -ItemType File" : "touch .env";
  checks.push(hasEnv ? { name: ".env", status: "PASS", detail: `present (${Object.keys(readEnvFile()).length} settings)` } : { name: ".env", status: "FAIL", detail: "missing", fix: `pnpm dev creates an empty one, or run: ${makeEnv}` });

  for (const [names, without] of OPTIONAL_ENV) {
    const missing = names.filter((n) => !env[n]?.trim());
    checks.push(
      missing.length
        ? { name: "optional setting", status: "OPTIONAL", detail: `${missing.join(", ")} not set: ${without}` }
        : { name: "optional setting", status: "PASS", detail: `${names.join(", ")} set` },
    );
  }
  if (env.TELEGRAM_BOT_TOKEN?.trim() && !env.TELEGRAM_CHAT_ID?.trim()) {
    checks.push({ name: "telegram", status: "FAIL", detail: "TELEGRAM_BOT_TOKEN is set without TELEGRAM_CHAT_ID: approver-bot will not start", fix: "set TELEGRAM_CHAT_ID in .env, or remove TELEGRAM_BOT_TOKEN" });
  }

  // Same resolution the adapter uses, so "present" here means the adapter can load them.
  const warn = console.warn;
  console.warn = () => {};
  const solana = loadConfig(env as NodeJS.ProcessEnv);
  console.warn = warn;
  if (solana.ok) checks.push({ name: "devnet keypairs", status: "PASS", detail: "present and matching scripts/solana/devnet.json" });
  else {
    for (const problem of solana.missing) {
      checks.push({
        name: "devnet keypairs",
        status: requireDevnet ? "FAIL" : "OPTIONAL",
        detail: problem,
        fix: "put deployer.json, agent.json and approver.json in ~/mandati-keys (or set MANDATI_KEYS); they must match scripts/solana/devnet.json",
      });
    }
  }
  checks.push(await rpcCheck(env.SOLANA_RPC_URL?.trim() || "https://api.devnet.solana.com", requireDevnet || solana.ok));
  return checks;
}

export function report(checks: Check[]): string {
  const paint: Record<Status, (s: string) => string> = { PASS: color.green, FAIL: color.red, OPTIONAL: color.yellow };
  const lines = checks.map((c) => `${paint[c.status](c.status.padEnd(8))}  ${c.name.padEnd(16)}  ${c.detail}${c.fix && c.status !== "PASS" ? `\n${" ".repeat(28)}fix: ${c.fix}` : ""}`);
  const failed = checks.filter((c) => c.status === "FAIL").length;
  const optional = checks.filter((c) => c.status === "OPTIONAL").length;
  lines.push("", failed ? color.red(`${failed} check(s) FAILED`) : color.green(`all required checks passed`) + (optional ? ` (${optional} optional item(s) missing)` : ""));
  return lines.join("\n");
}

export async function main(args: string[]): Promise<number> {
  const checks = await runChecks(args.includes("--require-devnet"));
  console.log(report(checks));
  return checks.some((c) => c.status === "FAIL") ? 1 : 0;
}
