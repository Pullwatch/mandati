// `pnpm dev`: starts the whole local stack in order, waits for health checks and prints a status table.
//   pnpm dev            start (Ctrl+C stops everything)
//   pnpm dev --watch    restart a service when its files change
//   pnpm dev:stop       stop it from another terminal
// Runs each service with plain node (no recursive pnpm run), and redacts secrets from their output.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import {
  ALL_PORTS, ENV_FILE, LONG_ROOT, ROOT, SERVICES, STATE_FILE, STOP_FILE, bindHost, busyPorts, color, effectiveEnv,
  health, killTree, plain, redactor, secretValues, sleep, table, urlHost, type Health, type Service,
} from "./lib.ts";

const watch = process.argv.includes("--watch");
const env = effectiveEnv();
const host = bindHost(env);
const redact = redactor(secretValues(env));
const START_TIMEOUT_MS = 45_000;
const WEB_TIMEOUT_MS = 180_000;

type Running = { service: Service; child: ChildProcess; exited: number | null };
const running: Running[] = [];
let stopping = false;

const longPathHint =
  process.platform === "win32" && ROOT.length > LONG_ROOT
    ? `This clone's path is ${ROOT.length} characters long. Windows limits paths to 260: pnpm test and pnpm build fail in folders this deep (pnpm dev itself ran at 193). If anything fails, move the clone to a short folder such as C:\\dev\\mandati.`
    : null;

function die(message: string): never {
  console.error(color.red(`\n${message}`));
  if (longPathHint) console.error(color.yellow(longPathHint));
  process.exit(1);
}

function pipe(r: Running, stream: NodeJS.ReadableStream | null): void {
  if (!stream) return;
  let rest = "";
  const emit = (line: string) => console.log(`${color.dim(`${r.service.name.padEnd(14)}|`)} ${redact(line)}`);
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    const lines = (rest + chunk).split(/\r?\n/);
    rest = lines.pop() ?? "";
    lines.forEach(emit);
  });
  stream.on("end", () => rest && emit(rest));
}

function start(service: Service): Running {
  const entry = path.join(ROOT, service.entry);
  // Absolute paths on the command line let dev:stop recognise exactly this clone's processes.
  const args =
    service.name === "web"
      ? [entry, "dev"]
      : ["--disable-warning=ExperimentalWarning", ...(watch ? ["--watch", "--watch-preserve-output"] : []), `--env-file-if-exists=${ENV_FILE}`, entry];
  const child = spawn(process.execPath, args, {
    cwd: path.join(ROOT, service.dir),
    env: { ...process.env, HOST: host },
    stdio: ["ignore", "pipe", "pipe"],
    // Own process group on Linux/macOS, so the whole tree can be signalled.
    detached: process.platform !== "win32",
  });
  const r: Running = { service, child, exited: null };
  pipe(r, child.stdout);
  pipe(r, child.stderr);
  child.on("error", (e) => console.error(color.red(`${service.name}: cannot start: ${e.message}`)));
  child.on("exit", (code, signal) => {
    r.exited = code ?? (signal ? 1 : 0);
    if (!stopping) console.error(color.red(`${service.name} STOPPED unexpectedly (exit ${code ?? signal}). The rest keeps running; Ctrl+C or pnpm dev:stop to end.`));
  });
  running.push(r);
  return r;
}

async function waitHealthy(r: Running): Promise<void> {
  const deadline = Date.now() + (r.service.name === "web" ? WEB_TIMEOUT_MS : START_TIMEOUT_MS);
  for (const { port, service } of r.service.ports) {
    for (;;) {
      if (r.exited !== null) throw new Error(`${r.service.name} exited with code ${r.exited} before it was healthy (see its lines above)`);
      const h = await health(r.service.host ?? host, port, service, r.service.name === "web" ? 60_000 : 2000);
      if (h.ok) break;
      if (Date.now() > deadline) throw new Error(`${service} on :${port} did not become healthy: ${h.problem}`);
      if (stopping) return;
      await sleep(300);
    }
  }
}

function describe(service: string, h: Health): { mode: string; note: string } {
  if (!h.ok) return { mode: "-", note: h.problem ?? "" };
  if (service === "solana-adapter") {
    return h.mode === "unconfigured"
      ? { mode: "STUB", note: "no devnet keys: refuses every Solana call (503). Nothing is faked" }
      : { mode: "DEVNET", note: "real Solana devnet" };
  }
  if (service === "tbc-sim") return { mode: "MOCK", note: "simulated bank, not real TBC" };
  if (service === "tbc-adapter") {
    return h.mode === "mock" ? { mode: "MOCK", note: "sim mode; the Gateway does not call it yet. Loopback only" } : { mode: "REAL", note: "TBC API: UNTESTED against the real bank" };
  }
  if (service.startsWith("kutaisi-")) return { mode: "MOCK", note: "invented shop and catalog" };
  if (service === "approver-bot") {
    return h.mode === "mock" ? { mode: "MOCK", note: "no TELEGRAM_BOT_TOKEN: approve with POST :4600/dev/press" } : { mode: "REAL", note: "Telegram" };
  }
  if (service === "agent") return { mode: "REAL", note: `extractor ${plain(String(h.body?.extractor))}, planner ${plain(String(h.body?.planner))}` };
  if (service === "web") return { mode: "REAL", note: `http://localhost:3000` };
  return { mode: "REAL", note: `fixed rules, no AI; approvals ${env.APPROVER_TOKEN?.trim() ? "need APPROVER_TOKEN" : "OPEN (APPROVER_TOKEN not set)"}` };
}

async function statusTable(): Promise<boolean> {
  const rows: string[][] = [];
  for (const r of running) {
    for (const { port, service } of r.service.ports) {
      const h = await health(r.service.host ?? host, port, service, 60_000);
      const d = describe(service, h);
      rows.push([service, `:${port}`, h.ok && r.exited === null ? "UP" : "DOWN", d.mode, d.note]);
    }
  }
  console.log(
    `\n${table(["service", "port", "state", "mode", "note"], rows, (text, row, col) => {
      if (col === 2) return text.startsWith("UP") ? color.green(text) : color.red(text);
      if (col === 3) return /^(REAL|DEVNET)/.test(text) ? color.green(text) : color.yellow(text);
      return text;
    })}`,
  );
  return rows.every((r) => r[2] === "UP");
}

async function stop(code: number): Promise<never> {
  if (!stopping) {
    stopping = true;
    console.log(color.dim("\nstopping the stack..."));
    await Promise.all(running.filter((r) => r.exited === null && r.child.pid).map((r) => killTree(r.child.pid!)));
    rmSync(STATE_FILE, { force: true });
    rmSync(STOP_FILE, { force: true });
  }
  process.exit(code);
}

for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) process.on(sig, () => void stop(0));

if (!existsSync(path.join(ROOT, "apps", "web", "node_modules", "next"))) die("Dependencies are not installed. Run: pnpm install");
if (longPathHint) console.warn(color.yellow(`WARNING: ${longPathHint}`));
if (host !== "127.0.0.1") {
  console.warn(color.yellow(`WARNING: HOST=${plain(host)}: the services have no login; anyone who can reach this address can use them.`));
  if (!["0.0.0.0", "::", "::1", "localhost"].includes(host)) console.warn(color.yellow("The services call each other on localhost, which this HOST does not cover."));
}

const busy = await busyPorts(host);
if (busy.length) die(`Ports already in use: ${busy.join(", ")}. Run "pnpm dev:stop"; if they stay busy, "pnpm doctor" says what to do.`);

rmSync(STOP_FILE, { force: true });
writeFileSync(STATE_FILE, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), ports: ALL_PORTS }) + "\n");
setInterval(() => {
  if (existsSync(STOP_FILE)) void stop(0);
  else if (running.length && running.every((r) => r.exited !== null)) void stop(1);
}, 500);

console.log(`Mandati stack: binding to ${urlHost(host)} (set HOST to change), ${watch ? "watch mode" : "no file watching (pnpm dev --watch)"}`);
try {
  for (const wave of [...new Set(SERVICES.map((s) => s.wave))].sort()) {
    if (stopping) break;
    await Promise.all(SERVICES.filter((s) => s.wave === wave).map((s) => waitHealthy(start(s))));
  }
  const allUp = await statusTable();
  if (!allUp) throw new Error("not every service is healthy");
  const telegram = env.TELEGRAM_BOT_TOKEN?.trim() ? "Telegram" : "mock approvals";
  console.log(color.green(`\nStack is up (${telegram}). Web: http://localhost:3000   Check it: pnpm demo:smoke   Stop: Ctrl+C or pnpm dev:stop\n`));
  // Read by pnpm demo:smoke and pnpm verify when they start the stack themselves.
  writeFileSync(STATE_FILE, JSON.stringify({ ...JSON.parse(readFileSync(STATE_FILE, "utf8")), ready: true }) + "\n");
} catch (e) {
  if (!stopping) {
    console.error(color.red(`\nSTART FAILED: ${e instanceof Error ? e.message : String(e)}`));
    if (longPathHint) console.error(color.yellow(longPathHint));
    await stop(1);
  }
}
