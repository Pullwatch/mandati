import { test } from "node:test";
import assert from "node:assert/strict";
import { redteamRows, smokeRows, testRow } from "../verify.ts";

const summary = (results: string[], extra = "") =>
  `${extra}\nSummary\n${results.map((r, i) => `  ${i + 1}  scenario number ${i + 1}      ${r}  something expected`).join("\n")}\n`;

test("red team: scenario 1 without keys is NOT RUN, never PASS; any other failure is FAIL", () => {
  const unproven = redteamRows(summary(["FAIL", ...Array(7).fill("PASS")], "   got:    NOT PROVEN: no devnet keys"), 1);
  assert.deepEqual(unproven.map((r) => r.status), ["PASS", "NOT RUN"]);
  assert.deepEqual(redteamRows(summary(["FAIL", ...Array(7).fill("PASS")], "   got:    200"), 1).map((r) => r.status), ["PASS", "FAIL"]);
  assert.deepEqual(redteamRows(summary(["PASS", "PASS", "FAIL", "PASS", "PASS", "PASS", "PASS", "PASS"]), 1).map((r) => r.status), ["FAIL", "PASS"]);
  assert.deepEqual(redteamRows("Red team needs the running stack.", 2).map((r) => r.status), ["FAIL"]);
});

test("tests: totals across packages; a silent or failing run is FAIL", () => {
  const out = "a test: # pass 3\na test: # fail 0\na test: # skipped 1\nb test: # pass 2\nb test: # fail 0\n";
  assert.deepEqual([testRow(out, 0).status, testRow(out, 0).detail], ["PASS", "5 passed, 0 failed, 1 skipped"]);
  assert.equal(testRow(out, 1).status, "FAIL");
  assert.equal(testRow("", 0).status, "FAIL");
});

test("smoke: devnet NOT RUN stays NOT RUN; a failed step or no steps is FAIL", () => {
  const step = (name: string, status: "PASS" | "FAIL" | "NOT RUN") => ({ name, status, detail: "d" });
  const rows = smokeRows([step("register", "PASS"), step("approval without token refused", "NOT RUN"), step("devnet: vault created", "NOT RUN")], 0);
  assert.deepEqual(rows.map((r) => r.status), ["PASS", "NOT RUN", "NOT RUN"]);
  assert.equal(smokeRows([step("register", "FAIL")], 1)[0]!.status, "FAIL");
  assert.equal(smokeRows([], 1)[0]!.status, "FAIL");
});
