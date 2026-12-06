// Georgian UX: every reason code is explained in both languages, the family note is signed and read
// back, money stays integer tetri, and the approval explanation says why.
import { test } from "node:test";
import assert from "node:assert/strict";
import { IntentMandate, ReasonCode, formatGel, verifySignedMandate } from "@mandati/shared";
import { ASK, explainAsk } from "../lib/explain.ts";
import { PRESETS, familyNote, readFamily } from "../lib/family.ts";
import { DEFAULT_DRAFT, buildMandate, draftProblems, signDraft } from "../lib/mandate.ts";
import { REASON_INFO } from "../lib/reasons.ts";
import { UI } from "../lib/text.ts";

const GEORGIAN = /[ა-ჰ]/;

test("every BLOCK and STEP_UP reason code has a title, a cause and a next step in Georgian and English", () => {
  assert.deepEqual(Object.keys(REASON_INFO).sort(), [...ReasonCode.options].sort());
  for (const [code, r] of Object.entries(REASON_INFO)) {
    for (const x of [r.title, r.why, r.next]) {
      assert.match(x.ka, GEORGIAN, code);
      assert.ok(x.en.length > 8 && !GEORGIAN.test(x.en), `${code}: ${x.en}`);
    }
  }
  assert.deepEqual(Object.entries(REASON_INFO).filter(([, r]) => r.kind === "ask").map(([c]) => c), ["PRICE_CHANGED", "ABOVE_STEP_UP_THRESHOLD", "CUMULATIVE_STEP_UP_THRESHOLD"]);
});

test("every wallet string keeps both languages", () => {
  for (const [key, x] of Object.entries({ ...UI, ...ASK })) assert.ok(x.ka && x.en, key);
});

test("the recipient and sender are part of the signed mandate and read back from it", async () => {
  const signed = await signDraft({ ...DEFAULT_DRAFT, note: "გთხოვ, ჩქარა" });
  assert.equal(await verifySignedMandate(signed), true);
  assert.deepEqual(readFamily(signed.mandate.note), { recipient: "დედა", sender: "ნინო, ბერლინი", note: "გთხოვ, ჩქარა" });
  assert.equal(signed.mandate.deliveryCity, "Kutaisi");
  assert.equal(readFamily("წამლები და საკვები დედისთვის"), null);
  assert.equal(readFamily(undefined), null);
  // Line breaks typed into a field cannot forge another line of the note.
  assert.equal(readFamily(familyNote("დედა\nგამგზავნი: სხვა", "ნინო", "", ""))!.sender, "ნინო");
  assert.ok(familyNote("a".repeat(60), "b".repeat(60), "c".repeat(60), "d".repeat(300)).length <= 500);
});

test("presets are signable, in integer tetri, with an 80 GEL approval threshold", () => {
  for (const p of PRESETS) {
    const draft = { ...DEFAULT_DRAFT, budgetGel: p.budgetGel, stepUpGel: p.stepUpGel, categories: p.categories, days: p.days };
    assert.deepEqual(draftProblems(draft), [], p.id);
    const m = IntentMandate.parse(buildMandate(draft));
    assert.equal(m.stepUpAboveTetri, 8000);
    assert.ok(Number.isInteger(m.budgetTetri));
    assert.equal(formatGel(m.budgetTetri), `${p.budgetGel}.00 ₾`);
  }
});

test("the approval explanation names the threshold and the exact difference", () => {
  const m = buildMandate(DEFAULT_DRAFT);
  const x = explainAsk(m, { amountTetri: 8750, merchantId: "kutaisi-pharmacy" }, ["ABOVE_STEP_UP_THRESHOLD", "PRICE_CHANGED"]);
  assert.equal(x.amount, "87.50 ₾");
  assert.equal(x.recipient, "დედა");
  assert.match(x.points[0]!.ka, /80\.00 ₾.*7\.50 ₾/);
  assert.match(x.points[0]!.en, /7\.50 ₾ above/);
  assert.equal(x.points.length, 2);
  assert.equal(explainAsk(m, { amountTetri: 100, merchantId: "kutaisi-grocery" }, []).points[0], ASK.unknown);
});
