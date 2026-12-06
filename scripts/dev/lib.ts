// Shared helpers for the dev scripts (stack, stop, doctor, smoke, rehearse, verify). No dependencies.
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseEnv, promisify } from "node:util";

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const ENV_FILE = path.join(ROOT, ".env");
export const STATE_FILE = path.join(ROOT, "scripts", "dev", ".stack.json");
export const STOP_FILE = path.join(ROOT, "scripts", "dev", ".stack.stop");

/** Beyond this, `pnpm -r` (test, build) passes Windows' 260 character path limit. It failed at 128 here. */
export const LONG_ROOT = 120;

export type Service = {
  name: string;
  /** Folder (from the repo root) the process runs in; its ./data lands there. */
  dir: string;
  /** Script from the repo root. */
  entry: string;
  ports: { port: number; service: string }[];
  /** Services of one wave start together; the next wave waits until they are healthy. */
  wave: number;
  /** Set when the service always binds here, whatever HOST says. */
  host?: string;
};

export const SERVICES: readonly Service[] = [
  {
    name: "merchants", dir: "services/merchants", entry: "services/merchants/src/server.ts", wave: 1,
    ports: [{ port: 5001, service: "kutaisi-pharmacy" }, { port: 5002, service: "kutaisi-grocery" }, { port: 5003, service: "kutaisi-market" }],
  },
  { name: "tbc-sim", dir: "services/tbc-sim", entry: "services/tbc-sim/src/server.ts", wave: 1, ports: [{ port: 4100, service: "tbc-sim" }] },
  { name: "solana-adapter", dir: "services/solana-adapter", entry: "services/solana-adapter/src/server.ts", wave: 1, ports: [{ port: 4300, service: "solana-adapter" }] },
  { name: "approver-bot", dir: "services/approver-bot", entry: "services/approver-bot/src/server.ts", wave: 1, ports: [{ port: 4600, service: "approver-bot" }] },
  { name: "gateway", dir: "services/gateway", entry: "services/gateway/src/server.ts", wave: 2, ports: [{ port: 4000, service: "gateway" }] },
  { name: "agent", dir: "services/agent", entry: "services/agent/src/server.ts", wave: 3, ports: [{ port: 4500, service: "agent" }] },
  // It can move bank money and has no login, so K1 keeps it on loopback regardless of HOST.
  { name: "tbc-adapter", dir: "services/tbc-adapter", entry: "services/tbc-adapter/src/server.ts", wave: 3, ports: [{ port: 4150, service: "tbc-adapter" }], host: "127.0.0.1" },
  { name: "web", dir: "apps/web", entry: "scripts/dev/web.mjs", wave: 4, ports: [{ port: 3000, service: "web" }] },
];

export const ALL_PORTS: readonly number[] = SERVICES.flatMap((s) => s.ports.map((p) => p.port)).sort((a, b) => a - b);

// ---------- environment ----------

/** Values of the root .env, without touching process.env. Never print these. */
export function readEnvFile(file: string = ENV_FILE): Record<string, string> {
  return existsSync(file) ? (parseEnv(readFileSync(file, "utf8")) as Record<string, string>) : {};
}

/** The environment a service sees: real environment variables win over .env, as with node --env-file. */
export function effectiveEnv(): Record<string, string | undefined> {
  return { ...readEnvFile(), ...process.env };
}

/** Address the services bind to. Default: this machine only. */
export function bindHost(env: Record<string, string | undefined> = effectiveEnv()): string {
  return env.HOST?.trim() || "127.0.0.1";
}

/** URL host for reaching a service bound to `host` from this machine. */
export function urlHost(host: string): string {
  const h = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host;
  return h.includes(":") ? `[${h}]` : h;
}

const SECRET_NAME = /TOKEN|SECRET|PASSWORD|API_?KEY|PRIVATE_KEY|CHAT_ID|CLIENT_ID/i;

/** Values that must never reach the terminal. */
export function secretValues(env: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  for (const [name, raw] of Object.entries(env)) {
    const value = raw?.trim();
    if (!value || value.length < 5) continue;
    if (SECRET_NAME.test(name)) out.push(value);
    // RPC providers put API keys in the URL.
    else if (/_URL$/.test(name) && /[?@]|\/v\d\/[A-Za-z0-9_-]{16,}/.test(value)) out.push(value);
  }
  return out.sort((a, b) => b.length - a.length);
}

/** Removes known secret values, Telegram bot tokens and keypair byte arrays from one line of output. */
export function redactor(secrets: readonly string[]): (line: string) => string {
  return (line) => {
    let out = line;
    for (const s of secrets) out = out.split(s).join("[redacted]");
    return out
      .replace(/\b(bot)?\d{6,}:[A-Za-z0-9_-]{30,}/g, "[redacted]")
      .replace(/\[(\s*\d{1,3}\s*,){31,}\s*\d{1,3}\s*\]/g, "[redacted]");
  };
}

/** Shows only scheme and host of a URL, which cannot carry a key. */
export function safeUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return "(not a valid URL)";
  }
}

// ---------- terminal ----------

const colored = !process.env.NO_COLOR && (!!process.env.FORCE_COLOR || !!process.stdout.isTTY);
const paint = (code: number) => (s: string) => (colored ? `\x1b[${code}m${s}\x1b[0m` : s);
export const color = { red: paint(31), green: paint(32), yellow: paint(33), blue: paint(36), dim: paint(2), bold: paint(1) };

/** Fixed-width table. Cells are padded before they are coloured, so escape codes do not break alignment. */
export function table(header: string[], rows: string[][], paintCell: (text: string, row: number, col: number) => string = (t) => t): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[], style: (t: string, col: number) => string) =>
    cells.map((c, i) => style(i === cells.length - 1 ? c : c.padEnd(widths[i]!), i)).join("  ");
  return [line(header, (t) => color.bold(t)), line(widths.map((w) => "-".repeat(w)), (t) => color.dim(t)), ...rows.map((r, n) => line(r, (t, i) => paintCell(t, n, i)))].join("\n");
}

/** Text from services or shops, made safe to print: no escape sequences or other control characters. */
export const plain = (s: string): string => s.replace(/[\p{Cc}\p{Cf}]/gu, " ");

// ---------- ports and health ----------

function connects(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** True if something answers on the port on this machine (IPv4 or IPv6 loopback, or the bind host). */
export async function portBusy(port: number, host = "127.0.0.1"): Promise<boolean> {
  const hosts = new Set(["127.0.0.1", "::1", urlHost(host).replace(/^\[|\]$/g, "")]);
  return (await Promise.all([...hosts].map((h) => connects(h, port, 700)))).some(Boolean);
}

export async function busyPorts(host = "127.0.0.1", ports: readonly number[] = ALL_PORTS): Promise<number[]> {
  const busy = await Promise.all(ports.map((p) => portBusy(p, host)));
  return ports.filter((_, i) => busy[i]);
}

export type Health = { ok: boolean; mode?: string; body?: Record<string, unknown>; problem?: string };

/** GET /health (the web app: GET /). Another program answering on the port is not healthy. */
export async function health(host: string, port: number, service: string, timeoutMs = 3000): Promise<Health> {
  const base = `http://${urlHost(host)}:${port}`;
  try {
    const res = await fetch(service === "web" ? `${base}/` : `${base}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false, problem: `HTTP ${res.status}` };
    if (service === "web") return { ok: true, mode: "real" };
    const body = (await res.json()) as Record<string, unknown>;
    if (body.service !== service) return { ok: false, problem: `port ${port} answers as "${plain(String(body.service))}", not ${service}` };
    return { ok: true, mode: String(body.mode ?? "?"), body };
  } catch (e) {
    return { ok: false, problem: e instanceof Error && e.name === "TimeoutError" ? "no answer in time" : "not reachable" };
  }
}

// ---------- processes ----------

const exec = promisify(execFile);

export type Proc = { pid: number; command: string };

/** All node processes with their command lines. */
export async function nodeProcesses(): Promise<Proc[]> {
  if (process.platform === "win32") {
    const script = "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }";
    const { stdout } = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`], { maxBuffer: 10_000_000 });
    return parseProcessList(stdout, /^(\d+)\t(.*)$/);
  }
  const { stdout } = await exec("ps", ["-eo", "pid=,args="], { maxBuffer: 10_000_000 });
  return parseProcessList(stdout, /^\s*(\d+)\s+(.*)$/).filter((p) => /(^|\/)node(\s|$)/.test(p.command));
}

function parseProcessList(out: string, pattern: RegExp): Proc[] {
  return out.split(/\r?\n/).flatMap((line) => {
    const m = pattern.exec(line);
    return m ? [{ pid: Number(m[1]), command: m[2]! }] : [];
  });
}

/** True if the command line is a Mandati service started from this clone with absolute paths. */
export function isStackProcess(command: string, root: string = ROOT, platform: string = process.platform): boolean {
  const norm = (s: string) => {
    const slashed = s.replaceAll("\\", "/");
    return platform === "win32" ? slashed.toLowerCase() : slashed;
  };
  const cmd = norm(command);
  const base = `${norm(root).replace(/\/$/, "")}/`;
  const markers = [...SERVICES.map((s) => s.entry), "scripts/dev/stack.ts"].map(norm);
  if (markers.some((m) => cmd.includes(base + m))) return true;
  // The Next.js binary and the server it forks.
  return cmd.includes(`${base}${norm("apps/web/node_modules/next/dist/")}`) || (cmd.includes(`${base}node_modules/.pnpm/next@`) && cmd.includes("/dist/"));
}

export async function killTree(pid: number): Promise<void> {
  if (process.platform === "win32") {
    await exec("taskkill", ["/T", "/F", "/PID", String(pid)]).catch(() => undefined);
    return;
  }
  // Children are started as process group leaders; fall back to the single process.
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
