// `pnpm dev:stop`: stops the stack started from this clone. Never kills processes it cannot identify as ours.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import process from "node:process";
import { STATE_FILE, STOP_FILE, bindHost, busyPorts, color, isStackProcess, killTree, nodeProcesses, sleep } from "./lib.ts";

/** False for a state file left behind by a runner that is gone. */
function runnerAlive(): boolean {
  try {
    process.kill((JSON.parse(readFileSync(STATE_FILE, "utf8")) as { pid: number }).pid, 0);
    return true;
  } catch {
    return false;
  }
}

let asked = false;
if (existsSync(STATE_FILE) && runnerAlive()) {
  // The running stack watches for this file and shuts its services down itself.
  writeFileSync(STOP_FILE, new Date().toISOString() + "\n");
  asked = true;
  for (let i = 0; i < 30 && existsSync(STATE_FILE); i++) await sleep(300);
}
const stoppedItself = asked && !existsSync(STATE_FILE);

// Left-overs: a stack whose terminal was closed, or one that did not react.
const leftovers = (await nodeProcesses()).filter((p) => p.pid !== process.pid && isStackProcess(p.command));
for (const p of leftovers) await killTree(p.pid);
rmSync(STATE_FILE, { force: true });
rmSync(STOP_FILE, { force: true });

if (stoppedItself) console.log("stack stopped");
if (leftovers.length) console.log(`killed ${leftovers.length} left-over process(es) of this clone`);
if (!stoppedItself && !leftovers.length) console.log("no running stack of this clone was found");

let busy = await busyPorts(bindHost());
for (let i = 0; i < 10 && busy.length; i++) {
  await sleep(500);
  busy = await busyPorts(bindHost());
}
if (busy.length) {
  const how = process.platform === "win32" ? "netstat -ano | findstr :PORT   then   taskkill /T /F /PID <pid>" : "lsof -i :PORT   then   kill <pid>";
  console.error(color.red(`Ports still in use by something this script does not recognise: ${busy.join(", ")}\n  Find it: ${how}`));
  process.exit(1);
}
console.log(color.green("all demo ports are free"));
