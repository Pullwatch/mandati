// `pnpm demo:smoke`: the whole demo story through the real services over HTTP, one screen of PASS / FAIL / NOT RUN.
// Uses the running stack, or starts one and stops it afterwards. Exit code 1 on any FAIL.
//   pnpm demo:smoke
//   pnpm demo:smoke --verbose    also print agent logs and flags
//   pnpm demo:smoke --no-start   fail instead of starting a stack
import { writeFileSync } from "node:fs";
import process from "node:process";
import { ALL_PORTS, bindHost, busyPorts, color, table } from "./lib.ts";
import { loadEnv, useStack } from "./run-stack.ts";
import { attempt, createStory, type Result } from "./story.ts";

const args = process.argv.slice(2);
const verbose = args.includes("--verbose");
const jsonFile = args.find((a) => a.startsWith("--json="))?.slice("--json=".length);

loadEnv();
if (args.includes("--no-start") && !(await busyPorts(bindHost())).length) {
  console.error("No stack is running. Start it with: pnpm dev");
  process.exit(1);
}

const rows: ({ name: string } & Result)[] = [];
let stack;
try {
  stack = await useStack();
} catch (e) {
  console.error(color.red(e instanceof Error ? e.message : String(e)));
  process.exit(1);
}

try {
  rows.push(
    stack.down.length
      ? { name: "services healthy", status: "FAIL", detail: `down: ${stack.down.join(", ")}`, facts: [] }
      : { name: "services healthy", status: "PASS", detail: `all ${ALL_PORTS.length} ports answer`, facts: [] },
  );
  const story = createStory();
  const plan: [string, () => Promise<Result>][] = [
    ["register signed mandate", story.steps.register],
    ["agent buys groceries (ALLOW)", story.steps.groceries],
    ["agent buys pharmacy (STEP_UP)", story.steps.stepUp],
    ["approval without token refused", story.steps.approveWithoutToken],
    ["approve via approver dev press", story.steps.approve],
    ["price jump (STEP_UP)", story.steps.priceJump],
    ["over-limit order (BLOCK)", story.steps.overLimit],
    ["poisoned shop run (0 orders)", story.steps.poisoned],
    ["Gateway skipped: bank cap", story.steps.bankBypass],
    ["revoke, then payment refused", story.steps.revoke],
    ["revocation: bank holds released", story.steps.holdsReleased],
    ["audit chains verify", story.steps.audit],
    ["devnet: vault created", story.devnet.vault],
    ["devnet: payment on chain", story.devnet.pay],
    ["devnet: Gateway skipped, refused", story.devnet.bypass],
    ["devnet: revoke on chain", story.devnet.revoke],
  ];
  for (const [name, step] of plan) rows.push({ name, ...(await attempt(step)) });
} finally {
  await stack.stop();
}

if (verbose) for (const r of rows) if (r.facts.length) console.log(`\n${r.name}\n  ${r.facts.join("\n  ")}`);

const width = Math.max(60, (process.stdout.columns ?? 140) - 44);
const clip = (s: string) => (s.length > width && !verbose ? `${s.slice(0, width - 1)}…` : s);
console.log(`\nMandati smoke test (bank, shops: MOCK; signing key: DEV fixture; Solana: devnet only)\n`);
console.log(
  table(["step", "result", "observed"], rows.map((r) => [r.name, r.status, clip(r.detail)]), (text, _row, col) =>
    col !== 1 ? text : text.startsWith("PASS") ? color.green(text) : text.startsWith("FAIL") ? color.red(text) : color.yellow(text),
  ),
);
const count = (s: Result["status"]) => rows.filter((r) => r.status === s).length;
console.log(`\n${count("PASS")} PASS, ${count("FAIL")} FAIL, ${count("NOT RUN")} NOT RUN`);
if (jsonFile) writeFileSync(jsonFile, JSON.stringify(rows.map(({ name, status, detail }) => ({ name, status, detail }))));
process.exit(count("FAIL") ? 1 : 0);
