import { test } from "node:test";
import assert from "node:assert/strict";
import { explorerUrl, fmtAmount, formatTable, judge } from "../onchain-demo-lib.ts";

const SIG = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
const ADDR = "7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp";

test("explorer links point at devnet and refuse anything that is not base58", () => {
  assert.equal(explorerUrl("tx", SIG), `https://explorer.solana.com/tx/${SIG}?cluster=devnet`);
  assert.equal(explorerUrl("address", ADDR), `https://explorer.solana.com/address/${ADDR}?cluster=devnet`);
  for (const bad of ["", "short", `${ADDR}?cluster=mainnet-beta`, "0OIl".repeat(10), "../../evil"]) {
    assert.throws(() => explorerUrl("tx", bad), /not a base58/);
  }
  assert.throws(() => explorerUrl("block" as "tx", ADDR), /unknown explorer kind/);
});

test("amounts are integer tetri shown with two decimals", () => {
  assert.equal(fmtAmount(25_000), "250.00");
  assert.equal(fmtAmount(4_080), "40.80");
  assert.equal(fmtAmount(5), "0.05");
  assert.equal(fmtAmount(0), "0.00");
  assert.equal(fmtAmount(-101), "-1.01");
  assert.throws(() => fmtAmount(1.5), /not an integer/);
});

test("judge: a refusal passes only with the exact expected error", () => {
  assert.equal(judge({ refuse: "BudgetExceeded" }, { signature: SIG, error: "BudgetExceeded" }).pass, true);
  const wrong = judge({ refuse: "BudgetExceeded" }, { signature: SIG, error: "ApprovalRequired" });
  assert.equal(wrong.pass, false);
  assert.deepEqual(wrong.failures, ["expected BudgetExceeded, got ApprovalRequired"]);
  const succeeded = judge({ refuse: "Revoked" }, { signature: SIG, error: null });
  assert.equal(succeeded.pass, false);
  assert.equal(succeeded.got, "accepted");
  assert.match(succeeded.failures[0]!, /THE TRANSACTION SUCCEEDED/);
});

test("judge: an acceptance fails on a refusal, on nothing sent, or on any failed read-back check", () => {
  assert.equal(judge({ accept: true }, { signature: SIG, error: null }, [{ label: "spent grew", pass: true }]).pass, true);
  assert.equal(judge({ accept: true }, { signature: SIG, error: "Expired" }).pass, false);
  const notSent = judge({ accept: true }, { signature: null, error: null });
  assert.equal(notSent.pass, false);
  assert.equal(notSent.got, "not sent");
  const check = judge({ refuse: "MerchantNotAllowed" }, { signature: SIG, error: "MerchantNotAllowed" }, [{ label: "spent did not move", pass: false, detail: "40.80 -> 50.80" }]);
  assert.equal(check.pass, false);
  assert.deepEqual(check.failures, ["spent did not move (40.80 -> 50.80)"]);
  assert.equal(check.expected, "refused: MerchantNotAllowed");
});

test("summary table: header, aligned columns, pipes escaped", () => {
  const out = formatTable([
    { step: "1. create", expected: "accepted", result: "accepted", verdict: "PASS", link: "https://x/tx/1" },
    { step: "2. a|b", expected: "refused: Revoked", result: "refused: Revoked", verdict: "FAIL", link: "-" },
  ]);
  const lines = out.split("\n");
  assert.equal(lines.length, 4);
  assert.match(lines[0]!, /^\| step +\| expected +\| on-chain result +\| verdict \| explorer link +\|$/);
  assert.match(lines[1]!, /^\|-+\|-+\|-+\|-+\|-+\|$/);
  assert.ok(lines[3]!.includes("2. a\\|b"));
  assert.ok(lines[3]!.includes("| FAIL "));
  assert.equal(new Set(lines.map((l) => l.length)).size, 1, "all rows have the same width");
});
