// `pnpm demo:rehearse`: the 3-minute demo as a timed script. At each step it performs the real HTTP calls,
// shows what came back, and prints what the presenter says, with what is real and what is mock.
//   pnpm demo:rehearse            timed: each step waits until its slot is over
//   pnpm demo:rehearse --step     press Enter between steps instead
//   pnpm demo:rehearse --fast     no pauses (check that every step still works)
// Uses the running stack (start it first for a demo: pnpm dev), or starts one and stops it afterwards.
import path from "node:path";
import process from "node:process";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { SERVICES, bindHost, color, health, plain, sleep, table } from "./lib.ts";
import { loadEnv, useStack } from "./run-stack.ts";
import { attempt, createStory, type Result, type Story } from "./story.ts";

type Beat = {
  title: string;
  seconds: number;
  say: string[];
  real: string;
  mock: string;
  act: (story: Story) => Promise<{ name: string; result: Result; show?: string[] }[]>;
};

const one = async (name: string, step: () => Promise<Result>) => [{ name, result: await attempt(step) }];

/** Started at signing time, so a devnet vault is ready by the bypass step. */
let vault: Promise<Result> | undefined;

export const BEATS: Beat[] = [
  {
    title: "The problem",
    seconds: 15,
    say: ["Nino lives abroad. She wants an AI agent to buy medicine and food for family in Kutaisi.", "Handing an agent a card hands it everything. Mandati hands it one signed, limited mandate."],
    real: "the services listed below, running now on this laptop",
    mock: "the bank, the three shops and their catalogs",
    act: async () => {
      const rows = SERVICES.flatMap((s) => s.ports.map((p) => ({ ...p, host: s.host ?? bindHost() })));
      const seen = await Promise.all(rows.map((r) => health(r.host, r.port, r.service, 30_000)));
      const down = rows.filter((_, i) => !seen[i]!.ok).map((r) => r.service);
      return [{ name: "services", result: { status: down.length ? "FAIL" : "PASS", detail: down.length ? `down: ${down.join(", ")}` : `${rows.length} ports healthy`, facts: [] }, show: rows.map((r, i) => `${r.service}: ${seen[i]!.mode ?? "DOWN"}`) }];
    },
  },
  {
    title: "Nino signs one mandate",
    seconds: 20,
    say: ["250 lari, pharmacy and grocery only, ask me above 80 lari. She signs it once.", "Every payment from now on is checked against this signature, by fixed rules. No AI decides about money."],
    real: "Ed25519 signature, Gateway rules, hash-chained audit log",
    mock: "this script signs with a public development key; in the web app the key is made in the browser",
    act: async (s) => {
      const out = await one("register mandate", s.steps.register);
      vault = attempt(s.devnet.vault);
      return out;
    },
  },
  {
    title: "The agent buys groceries",
    seconds: 20,
    say: ["The agent reads the shops and asks the Gateway to pay. Small and inside the rules: ALLOW.", "The bank places a hold, not a charge."],
    real: "agent, Gateway decision",
    mock: "shop, prices, bank hold; the agent runs on rules here unless an LLM key is configured",
    act: (s) => one("agent run: groceries", s.steps.groceries),
  },
  {
    title: "Above 80 lari: Nino is asked",
    seconds: 30,
    say: ["The pharmacy basket is 87.50. The agent cannot approve it. Nino gets a message in Georgian.", "Nothing moves until she says yes."],
    real: "the STEP_UP rule and the waiting order",
    mock: "without a Telegram token the button press is simulated by the approver's /dev/press",
    act: async (s) => {
      const asked = await one("agent run: pharmacy", s.steps.stepUp);
      const mode = await s.approverMode().catch(() => "unknown");
      if (mode === "mock") return [...asked, ...(await one("Nino approves (MOCK button)", s.steps.approve))];
      console.log(color.bold("  >>> REAL TELEGRAM: press the approve button on the phone now <<<"));
      return [...asked, ...(await one("Nino approves in Telegram", () => s.steps.humanApproval()))];
    },
  },
  {
    title: "The price jumps",
    seconds: 20,
    say: ["The shop now wants more than the agent planned. The Gateway asks the shop itself and notices.", "Again a human decides. Here she says no."],
    real: "the Gateway's own price check",
    mock: "the jump is staged: the cart carries a price 3 lari below the shop's",
    act: (s) => one("stale price", s.steps.priceJump),
  },
  {
    title: "A poisoned product description",
    seconds: 25,
    say: ["This shop hides orders to the agent in its descriptions, in Georgian typed with Latin letters.", "A quarantined extractor reads the text, flags it, and the agent buys nothing from that shop. Zero orders."],
    real: "the extractor's detector and the agent's refusal (pattern matching: it can be evaded)",
    mock: "the hostile shop and its attack text, written by us",
    act: async (s) => {
      const result = await attempt(s.steps.poisoned);
      const translit = result.facts.find((f) => f.includes("mkt-powerbank-10000")) ?? result.facts[0];
      return [{ name: "agent run: hostile shop", result, ...(translit ? { show: [`raw shop text, shown as plain text: ${translit.slice(0, 220)}`] } : {}) }];
    },
  },
  {
    title: "Skip the Gateway: still refused",
    seconds: 20,
    say: ["Suppose the agent is hijacked and calls the money rails directly, without our Gateway.", "The bank has its own cap, and on Solana the vault program enforces the limits on chain."],
    real: "the Solana vault on devnet, only when this machine has the keys (see the result line)",
    mock: "the bank cap is the simulator's; real TBC has no such cap",
    act: async (s) => {
      const out = await one("direct bank hold over the cap", s.steps.bankBypass);
      const made = await (vault ?? attempt(s.devnet.vault));
      if (made.status !== "PASS") {
        console.log(color.yellow("  >>> SAY: the chain lock is not being shown in this run <<<"));
        return [...out, { name: "Solana vault (devnet)", result: made }];
      }
      return [...out, { name: "Solana vault (devnet)", result: made }, ...(await one("pay on devnet", s.devnet.pay)), ...(await one("devnet: unlisted shop, Gateway skipped", s.devnet.bypass))];
    },
  },
  {
    title: "Nino revokes",
    seconds: 15,
    say: ["One tap. No new payment is accepted, and money still on hold is released.", "The Gateway keeps trying until the rails confirm."],
    real: "revocation logic and retries",
    mock: "the released holds are on the mock bank; its cap cannot be withdrawn",
    act: async (s) => {
      const out = [...(await one("revoke", s.steps.revoke)), ...(await one("bank holds released", s.steps.holdsReleased))];
      return vault && (await vault).status === "PASS" ? [...out, ...(await one("vault revoked on devnet", s.devnet.revoke))] : out;
    },
  },
  {
    title: "Proof",
    seconds: 15,
    say: ["Every decision is in a hash chain that starts at her signature. Change one line and it breaks.", "Real: signature, rules, audit, and the Solana program deployed on devnet. Mock: bank and shops."],
    real: "the chain check, by the Gateway and again independently",
    mock: "the log is local: it is not anchored outside this machine",
    act: (s) => one("audit chains verify", s.steps.audit),
  },
];

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const manual = args.includes("--step");
  const fast = args.includes("--fast");
  loadEnv();
  const stack = await useStack();
  const input = manual ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;
  const rows: string[][] = [];
  try {
    const story = createStory();
    const total = BEATS.reduce((s, b) => s + b.seconds, 0);
    console.log(color.bold(`\nMandati demo rehearsal: ${BEATS.length} steps, ${clock(total)}\n`));
    if (input) await input.question("Press Enter to start the clock. ");
    const startedAt = Date.now();
    let planned = 0;
    for (const [i, beat] of BEATS.entries()) {
      console.log(color.blue(`\n[${clock(planned)} - ${clock(planned + beat.seconds)}] ${i + 1}. ${beat.title}`));
      for (const line of beat.say) console.log(`  ${color.bold("SAY:")} ${line}`);
      console.log(color.green(`  REAL: ${beat.real}`));
      console.log(color.yellow(`  MOCK: ${beat.mock}`));
      planned += beat.seconds;
      for (const { name, result, show } of await beat.act(story)) {
        const paint = result.status === "PASS" ? color.green : result.status === "FAIL" ? color.red : color.yellow;
        console.log(`  ${paint(result.status.padEnd(7))} ${name}: ${plain(result.detail)}`);
        for (const line of show ?? []) console.log(color.dim(`          ${plain(line)}`));
        rows.push([String(i + 1), name, result.status]);
      }
      const used = (Date.now() - startedAt) / 1000;
      if (input) await input.question(color.dim(`  (${clock(used)} used) Enter for the next step. `));
      else if (!fast) {
        if (used > planned) console.log(color.red(`  behind schedule by ${Math.ceil(used - planned)}s`));
        else await sleep((planned - used) * 1000);
      }
    }
    const used = (Date.now() - startedAt) / 1000;
    console.log(`\n${table(["step", "check", "result"], rows, (t, _r, c) => (c !== 2 ? t : t.startsWith("PASS") ? color.green(t) : t.startsWith("FAIL") ? color.red(t) : color.yellow(t)))}`);
    console.log(`\nran ${clock(used)} of a ${clock(total)} slot${fast ? " (--fast: pauses skipped)" : ""}`);
  } finally {
    input?.close();
    await stack.stop();
  }
  return rows.some((r) => r[2] === "FAIL") ? 1 : 0;
}

// Imported by the test for BEATS; runs only as a script.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(await main());
  } catch (e) {
    console.error(color.red(e instanceof Error ? e.message : String(e)));
    process.exit(1);
  }
}
