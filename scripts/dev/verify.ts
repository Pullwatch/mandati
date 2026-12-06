// `pnpm verify`: the pre-submission check. Preflight, typecheck, all tests, then smoke test and red team
// against a running stack, and one table of PASS / FAIL / NOT RUN. Exit code 1 on any FAIL.
//   pnpm verify                    devnet items without keys are NOT RUN
//   pnpm verify --require-devnet   preflight fails without devnet keys and RPC (use on the submitting machine)
//   pnpm verify --strict           NOT RUN also gives exit code 1
// Run it with the stack stopped (pnpm dev:stop): preflight checks that the ports are free.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { ROOT, color, effectiveEnv, redactor, secretValues, table } from "./lib.ts";
import { loadEnv, useStack } from "./run-stack.ts";

export type Status = "PASS" | "FAIL" | "NOT RUN";
export type Row = { check: string; status: Status; detail: string };

/** Totals over the TAP output of every package's `node --test`. */
export function testRow(output: string, code: number): Row {
  const sum = (key: string) => [...output.matchAll(new RegExp(`# ${key} (\\d+)`, "g"))].reduce((s, m) => s + Number(m[1]), 0);
  const [passed, failed, skipped] = [sum("pass"), sum("fail"), sum("skipped")];
  const ok = code === 0 && failed === 0 && passed > 0;
  return { check: "all tests (pnpm test)", status: ok ? "PASS" : "FAIL", detail: `${passed} passed, ${failed} failed, ${skipped} skipped${code ? `, exit ${code}` : ""}` };
}

/** Scenario 1 needs devnet keys: "NOT PROVEN" is NOT RUN here, any other failure of it is a failure. */
export function redteamRows(output: string, code: number): Row[] {
  const results = [...output.matchAll(/^ {2}(\d) {2}.+? {2}(PASS|FAIL) {2}/gm)].map((m) => ({ n: Number(m[1]), pass: m[2] === "PASS" }));
  if (results.length !== 8) return [{ check: "red team", status: "FAIL", detail: code === 2 ? "services were down" : `no complete summary (exit ${code})` }];
  const local = results.filter((r) => r.n !== 1);
  const failed = local.filter((r) => !r.pass).map((r) => r.n);
  const chain = results.find((r) => r.n === 1)!;
  const unproven = !chain.pass && /got: +NOT PROVEN/.test(output);
  return [
    { check: "red team: scenarios 2-8", status: failed.length ? "FAIL" : "PASS", detail: failed.length ? `failed: ${failed.join(", ")}` : "7 of 7 attacks refused" },
    {
      check: "red team 1: Gateway bypass on devnet",
      status: chain.pass ? "PASS" : unproven ? "NOT RUN" : "FAIL",
      detail: chain.pass ? "the adapter refused the made-up order before any transaction (ORDER_UNKNOWN)" : unproven ? "no devnet keys on this machine" : "see redteam.log",
    },
  ];
}

export function smokeRows(steps: { name: string; status: Status; detail: string }[], code: number): Row[] {
  const devnet = steps.filter((s) => s.name.startsWith("devnet:"));
  const token = steps.filter((s) => s.name === "approval without token refused");
  const local = steps.filter((s) => !devnet.includes(s) && !token.includes(s));
  const group = (check: string, list: typeof steps): Row => {
    const bad = list.filter((s) => s.status === "FAIL");
    const skipped = list.filter((s) => s.status === "NOT RUN");
    const status: Status = !list.length || bad.length ? "FAIL" : skipped.length ? "NOT RUN" : "PASS";
    const named = bad.length ? bad : skipped;
    return { check, status, detail: `${list.length - bad.length - skipped.length} of ${list.length} steps passed${named.length ? `; ${named[0]!.name}: ${named[0]!.detail}` : ""}` };
  };
  const rows = [group("smoke test: local story", local), group("smoke test: approval needs token", token), group("smoke test: Solana devnet", devnet)];
  if (code !== 0 && rows.every((r) => r.status !== "FAIL")) rows.push({ check: "smoke test", status: "FAIL", detail: `exit ${code}` });
  return rows;
}

function run(command: string, args: string[], shell = false): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const env = { ...process.env, NO_COLOR: "1", FORCE_COLOR: "" };
    const child = shell ? spawn([command, ...args].join(" "), { cwd: ROOT, env, shell: true }) : spawn(command, args, { cwd: ROOT, env });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", (e) => resolve({ code: 1, output: `${output}\n${e.message}` }));
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  loadEnv();
  const clean = redactor(secretValues(effectiveEnv()));
  const dir = mkdtempSync(path.join(os.tmpdir(), "mandati-verify-"));
  mkdirSync(dir, { recursive: true });
  const keep = (name: string, output: string) => writeFileSync(path.join(dir, name), output.split("\n").map(clean).join("\n"));
  const rows: Row[] = [];
  const step = async (title: string, work: () => Promise<Row[]>) => {
    console.log(color.dim(`running: ${title}...`));
    try {
      rows.push(...(await work()));
    } catch (e) {
      rows.push({ check: title, status: "FAIL", detail: clean(e instanceof Error ? e.message : String(e)).split("\n")[0]! });
    }
  };
  const node = (script: string, ...rest: string[]) => run(process.execPath, [path.join(ROOT, script), ...rest]);

  await step("preflight", async () => {
    const r = await node("scripts/dev/doctor.mjs", ...(args.includes("--require-devnet") ? ["--require-devnet"] : []));
    keep("doctor.log", r.output);
    const failed = [...r.output.matchAll(/^FAIL +(.+)$/gm)].map((m) => m[1]!.replace(/ {2,}/g, ": "));
    return [{ check: "preflight (pnpm preflight)", status: r.code ? "FAIL" : "PASS", detail: r.code ? failed.slice(0, 2).join("; ") || `exit ${r.code}` : "required checks passed" }];
  });
  await step("typecheck", async () => {
    const r = await node("scripts/dev/typecheck.ts");
    keep("typecheck.log", r.output);
    const bad = [...r.output.matchAll(/^FAIL +(\S+)/gm)].map((m) => m[1]);
    const total = [...r.output.matchAll(/^(PASS|FAIL) /gm)].length;
    return [{ check: "typecheck", status: r.code || !total ? "FAIL" : "PASS", detail: bad.length ? `failed: ${bad.join(", ")}` : `${total} projects` }];
  });
  await step("tests", async () => {
    const r = await run("pnpm", ["test"], true);
    keep("test.log", r.output);
    return [testRow(r.output, r.code)];
  });

  let stack: Awaited<ReturnType<typeof useStack>> | undefined;
  await step("start the stack", async () => {
    stack = await useStack((l) => console.log(color.dim(l)));
    return stack.down.length ? [{ check: "running services", status: "FAIL", detail: `down: ${stack.down.join(", ")}` }] : [];
  });
  if (stack) {
    try {
      await step("smoke test", async () => {
        const json = path.join(dir, "smoke.json");
        const r = await node("scripts/dev/smoke.ts", "--no-start", "--verbose", `--json=${json}`);
        keep("smoke.log", r.output);
        return smokeRows(JSON.parse(readFileSync(json, "utf8")), r.code);
      });
      await step("red team", async () => {
        const r = await run(process.execPath, [`--env-file-if-exists=${path.join(ROOT, ".env")}`, path.join(ROOT, "redteam", "run.ts")]);
        keep("redteam.log", r.output);
        return redteamRows(r.output, r.code);
      });
    } finally {
      await stack.stop();
    }
  } else {
    rows.push({ check: "smoke test", status: "NOT RUN", detail: "no stack" }, { check: "red team", status: "NOT RUN", detail: "no stack" });
  }

  const git = async (...a: string[]) => (await run("git", a)).output.trim();
  const commit = await git("rev-parse", "--short", "HEAD");
  // git's warnings arrive on stderr and are not changes.
  const dirty = (await git("status", "--porcelain")).split("\n").filter((l) => /^[ MADRCU?]{1,2} /.test(l)).length;

  console.log(`\nMandati verification  ${new Date().toISOString()}  commit ${commit}${dirty ? color.yellow(`  + ${dirty} uncommitted change(s)`) : ""}`);
  console.log("Bank and shops are MOCK. NOT RUN means it was not checked, not that it works.\n");
  console.log(table(["check", "result", "detail"], rows.map((r) => [r.check, r.status, clean(r.detail).slice(0, 110)]), (t, _r, c) => (c !== 1 ? t : t.startsWith("PASS") ? color.green(t) : t.startsWith("FAIL") ? color.red(t) : color.yellow(t))));
  const count = (s: Status) => rows.filter((r) => r.status === s).length;
  console.log(`\n${count("PASS")} PASS, ${count("FAIL")} FAIL, ${count("NOT RUN")} NOT RUN    logs: ${dir}`);
  return count("FAIL") || (args.includes("--strict") && count("NOT RUN")) ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main());
