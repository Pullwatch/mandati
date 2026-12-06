// For scripts that need the stack: use the running one, or start our own and stop it again.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { ENV_FILE, ROOT, SERVICES, STATE_FILE, STOP_FILE, bindHost, busyPorts, effectiveEnv, health, killTree, redactor, secretValues, sleep } from "./lib.ts";

export type Stack = { started: boolean; down: string[]; stop: () => Promise<void> };

async function downServices(): Promise<string[]> {
  const host = bindHost();
  const all = SERVICES.flatMap((s) => s.ports.map((p) => ({ ...p, host: s.host ?? host })));
  const results = await Promise.all(all.map((p) => health(p.host, p.port, p.service, p.service === "web" ? 60_000 : 3000)));
  return all.flatMap((p, i) => (results[i]!.ok ? [] : [`${p.service} :${p.port} (${results[i]!.problem})`]));
}

/** Settings from .env for the scripts themselves (APPROVER_TOKEN). Real environment variables win. */
export function loadEnv(): void {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
}

export async function useStack(log: (line: string) => void = console.log): Promise<Stack> {
  const busy = await busyPorts(bindHost());
  if (busy.length) {
    log(`using the services already listening on ${busy.length} demo port(s)`);
    return { started: false, down: await downServices(), stop: async () => {} };
  }
  const logFile = path.join(os.tmpdir(), `mandati-stack-${process.pid}.log`);
  log(`no stack is running: starting one (its output: ${logFile})`);
  const ensure = spawnSync(process.execPath, [path.join(ROOT, "scripts", "dev", "ensure-env.mjs")], { stdio: "inherit" });
  if (ensure.status !== 0) throw new Error("cannot start the stack");
  loadEnv();
  rmSync(STATE_FILE, { force: true });
  const fd = openSync(logFile, "w");
  const child = spawn(process.execPath, [path.join(ROOT, "scripts", "dev", "stack.ts")], { cwd: ROOT, stdio: ["ignore", fd, fd], detached: process.platform !== "win32" });
  closeSync(fd);
  let exited = false;
  child.on("exit", () => (exited = true));

  const stop = async () => {
    if (!exited) {
      writeFileSync(STOP_FILE, "stop\n");
      for (let i = 0; i < 40 && !exited; i++) await sleep(250);
      if (!exited && child.pid) await killTree(child.pid);
    }
  };
  const ready = () => {
    try {
      return (JSON.parse(readFileSync(STATE_FILE, "utf8")) as { ready?: boolean }).ready === true;
    } catch {
      return false;
    }
  };
  const deadline = Date.now() + 240_000;
  while (!ready()) {
    if (exited || Date.now() > deadline) {
      await stop();
      const clean = redactor(secretValues(effectiveEnv()));
      const tail = readFileSync(logFile, "utf8").trim().split(/\r?\n/).slice(-15).map(clean).join("\n");
      throw new Error(`the stack did not start. Last lines:\n${tail}`);
    }
    await sleep(500);
  }
  return { started: true, down: [], stop };
}
