// Run: node --test "app/control/phone/*.test.ts" (from apps/web).
import { test } from "node:test";
import assert from "node:assert/strict";
import { FEATURES, FEATURE_IDS, FEATURE_NAMES, isFeatureId, isReady } from "./features.ts";

test("map has exactly the nine features, in order", () => {
  assert.deepEqual(Object.keys(FEATURES), ["mandate", "payments", "approvals", "vault", "audit", "demoPanel", "revoke", "shop", "attackLab"]);
  assert.deepEqual(Object.keys(FEATURES), [...FEATURE_IDS]);
});

test("every status is ready or under_development", () => {
  for (const s of Object.values(FEATURES)) assert.ok(s === "ready" || s === "under_development", s);
});

test("every feature is ready (shop and attack lab included)", () => {
  const ready = new Set(["mandate", "payments", "approvals", "vault", "audit", "demoPanel", "revoke", "shop", "attackLab"]);
  for (const id of FEATURE_IDS) {
    assert.equal(FEATURES[id], ready.has(id) ? "ready" : "under_development", id);
    assert.equal(isReady(id), ready.has(id), id);
  }
});

test("isReady follows the map it is given", () => {
  assert.equal(isReady("shop", { ...FEATURES, shop: "under_development" }), false);
  assert.equal(isReady("shop", { ...FEATURES, shop: "ready" }), true);
});

test("map and names are frozen", () => {
  assert.ok(Object.isFrozen(FEATURES));
  assert.ok(Object.isFrozen(FEATURE_NAMES));
});

test("every feature has a non-empty display name", () => {
  for (const id of FEATURE_IDS) assert.ok(FEATURE_NAMES[id].trim().length > 0, id);
});

test("isFeatureId accepts known ids only", () => {
  assert.equal(isFeatureId("vault"), true);
  for (const bad of ["", "Vault", "toString", "__proto__", undefined, null, 1]) assert.equal(isFeatureId(bad), false, String(bad));
});
