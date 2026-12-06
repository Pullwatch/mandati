// Tampered transactions must never be signed. The chain here is the MOCK from helpers.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPayMessage, COMPUTE_BUDGET_PROGRAM, SignRefused, signCheckedPay, type ExpectedPay, type RefusalReason } from "../src/guard.ts";
import { associatedTokenAddress, compileMessage, httpRpc, pubkey, RpcError, SYSTEM_PROGRAM, TOKEN_PROGRAM, Writer, type Instruction } from "../src/solana.ts";
import { payIx, vaultAddress } from "../src/vault.ts";
import { fakeChain, spyKeypair, randomKeypair, tokenData, vaultData } from "./helpers.ts";

const k = (n: number) => pubkey(new Uint8Array(32).fill(n));

function setup({ approved = false, amount = 4500 } = {}) {
  const agent = spyKeypair();
  const approver = spyKeypair();
  const programId = k(42);
  const mint = k(43);
  const merchantWallet = randomKeypair().publicKey;
  const merchantToken = associatedTokenAddress(merchantWallet, mint);
  const owner = randomKeypair().publicKey;
  const mandateHash = "ab".repeat(32);
  const vault = vaultAddress(programId, Buffer.from(mandateHash, "hex"));
  const vaultToken = associatedTokenAddress(vault, mint);
  const terms = { budget: 25000, stepUpAbove: 8000, expiresAt: 1_900_000_000 };
  const chain = fakeChain({ programId, mint });
  chain.accounts.set(vault.base58, { owner: programId.base58, data: vaultData({ owner, agent: agent.publicKey, approver: approver.publicKey, mint, mandateHash, mandateId: "mnd_test0001", spent: 0, revoked: false, merchants: [merchantWallet], ...terms }) });
  chain.accounts.set(vaultToken.base58, { owner: TOKEN_PROGRAM.base58, data: tokenData(mint, vault, 25000n) });
  chain.accounts.set(merchantToken.base58, { owner: TOKEN_PROGRAM.base58, data: tokenData(mint, merchantWallet, 100n) });

  const expected: ExpectedPay = {
    programId, mint, agent: agent.publicKey, approver: approved ? approver.publicKey : null, vaultApprover: approver.publicKey,
    merchantWallet, merchantToken, orderId: "ord_grocery000001", amount,
    vault: { owner, mandateHash, merchants: [merchantWallet], ...terms },
  };
  const good = () => payIx({ programId, agent: agent.publicKey, approver: expected.approver, vault, mint, merchantToken, orderId: expected.orderId, amount });
  const compile = (ixs: Instruction[], payer = agent.publicKey) => compileMessage(payer, ixs, k(5).base58).message;
  const sign = (message: Uint8Array) => signCheckedPay(chain.rpc, message, expected, approved ? [agent, approver] : [agent]);
  /** Asserts the refusal reason and that no key was touched. */
  const refused = async (message: Uint8Array, reason: RefusalReason) => {
    await assert.rejects(sign(message), (e: unknown) => e instanceof SignRefused && e.reason === reason, reason);
    assert.deepEqual([agent.signed, approver.signed, chain.sent.length], [0, 0, 0]);
  };
  return { chain, agent, approver, expected, good, compile, sign, refused, programId, mint, vault, vaultToken, merchantToken };
}

/** The good pay instruction with one account replaced. */
const withKey = (ix: Instruction, i: number, over: Partial<Instruction["keys"][number]>): Instruction => ({ ...ix, keys: ix.keys.map((x, j) => (j === i ? { ...x, ...over } : x)) });
const payData = (orderId: string, amount: number) => new Writer().raw([119, 18, 216, 65, 192, 117, 122, 220]).string(orderId).u64(amount).done();
const budgetIx = (data: Uint8Array): Instruction => ({ programId: COMPUTE_BUDGET_PROGRAM, keys: [], data });

test("happy path: simulated first, then signed once by the agent only", async () => {
  const t = setup();
  const message = t.compile([t.good()]);
  const { wire, signature } = await t.sign(message);
  assert.deepEqual([t.agent.signed, t.approver.signed, t.chain.simulated.length], [1, 0, 1]);
  assert.deepEqual(wire.slice(65), message);
  assert.equal(await t.chain.rpc.sendSigned(wire, signature), signature); // the mock verifies the Ed25519 signature
});

test("happy path above the threshold: agent and approver both sign", async () => {
  const t = setup({ approved: true, amount: 9430 });
  const { wire, signature } = await t.sign(t.compile([t.good()]));
  assert.deepEqual([t.agent.signed, t.approver.signed, wire[0]], [1, 1, 2]);
  await t.chain.rpc.sendSigned(wire, signature);
});

test("happy path with bounded compute-budget instructions", async () => {
  const t = setup();
  const ixs = [budgetIx(new Writer().u8(2).u32(200_000).done()), budgetIx(new Writer().u8(3).u64(1000).done()), t.good()];
  await t.sign(t.compile(ixs));
  assert.equal(t.agent.signed, 1);
});

test("tampered: swapped destination, inflated amount, extra instruction, wrong program", async () => {
  const t = setup();
  const attacker = associatedTokenAddress(randomKeypair().publicKey, t.mint);
  await t.refused(t.compile([withKey(t.good(), 4, { pubkey: attacker })]), "WRONG_DESTINATION");
  await t.refused(t.compile([{ ...t.good(), data: payData(t.expected.orderId, 24000) }]), "WRONG_AMOUNT");
  const drain: Instruction = { programId: SYSTEM_PROGRAM, keys: [{ pubkey: t.agent.publicKey, isSigner: true, isWritable: true }, { pubkey: attacker, isSigner: false, isWritable: true }], data: new Writer().u32(2).u64(1_000_000).done() };
  await t.refused(t.compile([t.good(), drain]), "UNEXPECTED_INSTRUCTION");
  await t.refused(t.compile([{ ...t.good(), programId: k(66) }]), "UNEXPECTED_PROGRAM");
  await t.refused(t.compile([t.good(), { programId: k(66), keys: [], data: new Uint8Array() }]), "UNEXPECTED_PROGRAM");
  assert.equal(t.chain.simulated.length, 0); // refused on the bytes, before the RPC is asked anything
});

test("tampered: every other field of the pay call", async () => {
  const t = setup();
  const g = t.good();
  const cases: [Instruction[], RefusalReason][] = [
    [[{ ...g, data: payData("ord_other00000001", 4500) }], "WRONG_ORDER_ID"],
    [[{ ...g, data: Uint8Array.from([...g.data, 0]) }], "WRONG_INSTRUCTION_DATA"],
    [[{ ...g, data: Uint8Array.from([170, 23, 31, 34, 133, 173, 93, 242]) }], "WRONG_INSTRUCTION_DATA"],
    [[withKey(g, 2, { pubkey: k(70) })], "WRONG_SOURCE"],
    [[withKey(g, 3, { pubkey: k(71) })], "WRONG_SOURCE"],
    [[withKey(g, 5, { pubkey: k(72) })], "WRONG_MINT"],
    [[withKey(g, 6, { pubkey: k(73) })], "WRONG_ACCOUNT"],
    [[withKey(g, 7, { pubkey: k(74) })], "UNEXPECTED_PROGRAM"],
    [[withKey(g, 1, { pubkey: t.approver.publicKey, isSigner: true })], "UNEXPECTED_SIGNERS"],
    [[withKey(g, 5, { isWritable: true })], "UNEXPECTED_WRITABLE"],
    [[{ ...g, keys: [...g.keys, { pubkey: k(75), isSigner: false, isWritable: true }] }], "WRONG_ACCOUNT"],
    [[g, g], "UNEXPECTED_INSTRUCTION"],
    [[budgetIx(new Writer().u8(3).u64(1_000_000_000_000n).done()), g], "UNEXPECTED_INSTRUCTION"],
    [[{ ...budgetIx(new Writer().u8(2).u32(1000).done()), keys: [{ pubkey: k(76), isSigner: false, isWritable: true }] }, g], "UNEXPECTED_INSTRUCTION"],
  ];
  for (const [ixs, reason] of cases) await t.refused(t.compile(ixs), reason);
  await t.refused(t.compile([g], randomKeypair().publicKey), "UNEXPECTED_SIGNERS"); // someone else as fee payer
  await t.refused(Uint8Array.from([...t.compile([g]), 0]), "MALFORMED_MESSAGE");
  await t.refused(Uint8Array.from([0x80, ...t.compile([g])]), "MALFORMED_MESSAGE");
  await t.refused(t.compile([g]).slice(0, 100), "MALFORMED_MESSAGE");
});

test("refuses on simulation error, missing post-state, wrong deltas, foreign token account", async () => {
  const over = setup({ amount: 9000 }); // above threshold, no approver
  await assert.rejects(over.sign(over.compile([over.good()])), (e: unknown) => e instanceof SignRefused && e.reason === "SIMULATION_FAILED" && !!e.simulation);
  assert.equal(over.agent.signed, 0);

  const silent = setup();
  silent.chain.rpc.simulate = async () => ({ err: null, logs: [], accounts: null });
  await silent.refused(silent.compile([silent.good()]), "SIMULATION_INCOMPLETE");

  const skim = setup();
  skim.chain.hooks.afterSimulate = (post) => post.set(skim.vaultToken.base58, { owner: TOKEN_PROGRAM.base58, data: tokenData(skim.mint, skim.vault, 0n) });
  await skim.refused(skim.compile([skim.good()]), "BALANCE_DELTA_MISMATCH");

  const foreign = setup();
  foreign.chain.accounts.set(foreign.merchantToken.base58, { owner: TOKEN_PROGRAM.base58, data: tokenData(foreign.mint, k(80), 0n) });
  await foreign.refused(foreign.compile([foreign.good()]), "TOKEN_ACCOUNT_MISMATCH");

  const offline = setup();
  offline.chain.rpc.simulate = async () => {
    throw new RpcError("simulateTransaction: timeout");
  };
  await assert.rejects(offline.sign(offline.compile([offline.good()])), RpcError);
  assert.equal(offline.agent.signed, 0);
});

test("the checks do not modify or depend on the caller's buffer after the call starts", async () => {
  const t = setup();
  const message = t.compile([t.good()]);
  const original = Uint8Array.from(message);
  const simulate = t.chain.rpc.simulate;
  t.chain.rpc.simulate = async (m, w, s) => {
    message.fill(0); // caller's buffer changes mid-flight
    return simulate(m, w, s);
  };
  const { wire } = await t.sign(message);
  assert.deepEqual(wire.slice(65), original);
  checkPayMessage(wire.slice(65), t.expected);
});

test("httpRpc.simulate sends zeroed signatures with sigVerify off and asks for the watched accounts", async (ctx) => {
  const t = setup();
  const message = t.compile([t.good()]);
  const requests: { method: string; params: any[] }[] = [];
  ctx.mock.method(globalThis, "fetch", async (_url: string, init: { body: string }) => {
    requests.push(JSON.parse(init.body));
    return Response.json({ result: { context: { slot: 9 }, value: { err: null, logs: ["ok"], accounts: [{ owner: TOKEN_PROGRAM.base58, data: [Buffer.from([1, 2]).toString("base64"), "base64"] }, null] } } });
  });
  const sim = await httpRpc("http://fake").simulate(message, [k(1), k(2)], 7);
  const { method, params } = requests[0]!;
  assert.equal(method, "simulateTransaction");
  const wire = Buffer.from(params[0], "base64");
  assert.deepEqual([wire[0], wire.subarray(1, 65).every((b) => b === 0), wire.length], [1, true, 65 + message.length]);
  assert.deepEqual([params[1].sigVerify, params[1].replaceRecentBlockhash, params[1].minContextSlot, params[1].accounts.addresses], [false, true, 7, [k(1).base58, k(2).base58]]);
  assert.deepEqual([[...sim.accounts![0]!.data], sim.accounts![1], sim.err], [[1, 2], null, null]);
});
