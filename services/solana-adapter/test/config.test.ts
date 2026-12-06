import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.ts";
import { keypairFromSeed } from "../src/solana.ts";

/** Throwaway keys and a matching devnet.json in a temp dir. */
function setup() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mandati cfg "));
  const wallet = (file: string) => {
    const seed = randomBytes(32);
    const kp = keypairFromSeed(seed);
    writeFileSync(path.join(dir, file), JSON.stringify([...seed, ...kp.publicKey.bytes]));
    return kp.publicKey.base58;
  };
  const owner = wallet("deployer.json");
  const agent = wallet("agent.json");
  const approver = wallet("approver.json");
  const devnet = path.join(dir, "devnet.json");
  writeFileSync(devnet, JSON.stringify({ cluster: "devnet", programId: owner, devgelMint: owner, owner: { wallet: owner, tokenAccount: owner }, agent, approver, merchants: {} }));
  return { dir, env: { MANDATI_KEYS: dir, SOLANA_DEVNET_CONFIG: devnet } };
}

const legacyPresent = existsSync(new URL("../../../.keys/agent.json", import.meta.url));

test("the old .env.example key path does not hide the keys in MANDATI_KEYS", { skip: legacyPresent }, () => {
  const s = setup();
  try {
    for (const value of ["./.keys/agent.json", ".keys/agent.json"]) assert.equal(loadConfig({ ...s.env, AGENT_KEYPAIR_PATH: value }).ok, true, value);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("any other explicit key path that is missing stays an error", () => {
  const s = setup();
  try {
    const r = loadConfig({ ...s.env, AGENT_KEYPAIR_PATH: path.join(s.dir, "nope.json") });
    assert.equal(r.ok, false);
    assert.match(r.ok ? "" : r.missing.join(), /AGENT_KEYPAIR_PATH .*nope\.json/);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a broken keypair file is reported without quoting its contents", () => {
  const s = setup();
  try {
    writeFileSync(path.join(s.dir, "agent.json"), "[211,212,213,SECRETBYTES");
    const r = loadConfig(s.env);
    assert.equal(r.ok, false);
    const text = r.ok ? "" : r.missing.join();
    assert.match(text, /not a readable Solana keypair file/);
    assert.doesNotMatch(text, /211|SECRET/);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});
