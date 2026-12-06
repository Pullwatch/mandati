// Pure helpers for scripts/solana/onchain-demo.ts: explorer links, amounts, expected-vs-actual and
// the summary table. No network, no keys, no side effects, so the unit tests can import this file.

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,88}$/;

/** explorer.solana.com link pinned to devnet. Refuses anything that is not a base58 address or signature. */
export function explorerUrl(kind: "tx" | "address", id: string): string {
  if (kind !== "tx" && kind !== "address") throw new Error(`unknown explorer kind: ${String(kind)}`);
  if (!BASE58.test(id)) throw new Error(`not a base58 ${kind}: ${JSON.stringify(id)}`);
  return `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;
}

/** Integer tetri (1/100 of a test token) as "250.00". */
export function fmtAmount(tetri: number): string {
  if (!Number.isSafeInteger(tetri)) throw new Error(`amount is not an integer: ${tetri}`);
  const sign = tetri < 0 ? "-" : "";
  const abs = Math.abs(tetri);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** What the program should answer: accept, or refuse with this error name. */
export type Expectation = { accept: true } | { refuse: string };
/** What the chain recorded. `error` null = the transaction succeeded. `signature` null = nothing was sent. */
export type Outcome = { signature: string | null; error: string | null };
/** Extra facts read back from chain after the step (spent moved by X, 2 signers, ...). */
export type Check = { label: string; pass: boolean; detail?: string };
export type Verdict = { pass: boolean; expected: string; got: string; failures: string[] };

export const describeExpectation = (e: Expectation): string => ("accept" in e ? "accepted" : `refused: ${e.refuse}`);

export function describeOutcome(o: Outcome): string {
  if (!o.signature) return `not sent${o.error ? ` (${o.error})` : ""}`;
  return o.error === null ? "accepted" : `refused: ${o.error}`;
}

/** Compares the expectation with what the chain recorded, plus every read-back check. Never assumes a pass. */
export function judge(e: Expectation, o: Outcome, checks: Check[] = []): Verdict {
  const failures: string[] = [];
  if (!o.signature) failures.push("no transaction reached the chain");
  else if ("accept" in e && o.error !== null) failures.push(`expected the program to accept, it refused: ${o.error}`);
  else if ("refuse" in e && o.error === null) failures.push(`expected ${e.refuse}, THE TRANSACTION SUCCEEDED`);
  else if ("refuse" in e && o.error !== e.refuse) failures.push(`expected ${e.refuse}, got ${o.error}`);
  for (const c of checks) if (!c.pass) failures.push(`${c.label}${c.detail ? ` (${c.detail})` : ""}`);
  return { pass: failures.length === 0, expected: describeExpectation(e), got: describeOutcome(o), failures };
}

export type TableRow = { step: string; expected: string; result: string; verdict: "PASS" | "FAIL"; link: string };

const cell = (s: string) => s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");

/** Markdown table with padded columns, readable both in a terminal and on GitHub. */
export function formatTable(rows: TableRow[]): string {
  const head = ["step", "expected", "on-chain result", "verdict", "explorer link"];
  const body = rows.map((r) => [r.step, r.expected, r.result, r.verdict, r.link].map(cell));
  const width = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i]!.length)));
  const line = (cols: string[]) => `| ${cols.map((c, i) => c.padEnd(width[i]!)).join(" | ")} |`;
  return [line(head), `|${width.map((w) => "-".repeat(w + 2)).join("|")}|`, ...body.map(line)].join("\n");
}
