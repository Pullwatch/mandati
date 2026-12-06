import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { checkPnpm } from "../doctor-checks.ts";
import { bindHost, health, isStackProcess, plain, portBusy, redactor, safeUrl, secretValues, urlHost } from "../lib.ts";

test("secrets are removed from service output, ordinary settings are not", () => {
  const env = {
    TELEGRAM_BOT_TOKEN: "1234567:AAbbCCddEEffGGhhIIjjKKllMMnnOOpp",
    APPROVER_TOKEN: "s3cret-approver-value",
    LLM_API_KEY: "sk-test-abcdef",
    SOLANA_RPC_URL: "https://rpc.example/?api-key=zzzz1111",
    GATEWAY_URL: "http://localhost:4000",
    AGENT_KEYPAIR_PATH: "/home/x/mandati-keys/agent.json",
    EXTRACTOR: "rules",
  };
  const clean = redactor(secretValues(env));
  const line = `a ${env.TELEGRAM_BOT_TOKEN} b ${env.APPROVER_TOKEN} c ${env.LLM_API_KEY} d ${env.SOLANA_RPC_URL} e ${env.GATEWAY_URL} f ${env.AGENT_KEYPAIR_PATH} rules`;
  assert.equal(clean(line), "a [redacted] b [redacted] c [redacted] d [redacted] e http://localhost:4000 f /home/x/mandati-keys/agent.json rules");
  // Even values that were never configured here: a bot token in a URL, a keypair array.
  assert.doesNotMatch(clean("https://api.telegram.org/bot987654321:ZZyyXXwwVVuuTTssRRqqPPooNNmmLLkk/getMe"), /ZZyy/);
  assert.equal(clean(`key [${Array.from({ length: 64 }, (_, i) => i).join(",")}] end`), "key [redacted] end");
  assert.equal(safeUrl("https://user:pw@rpc.example/v2/KEY?x=1"), "https://rpc.example");
});

test("dev:stop only recognises processes of this clone", () => {
  const root = "C:\\dev\\mandati";
  const ours = [
    '"C:\\Program Files\\nodejs\\node.exe" --env-file-if-exists=C:\\dev\\mandati\\.env C:\\dev\\mandati\\services\\gateway\\src\\server.ts',
    '"node.exe" c:\\DEV\\mandati\\scripts\\dev\\web.mjs dev',
    "node C:\\dev\\mandati\\apps\\web\\node_modules\\next\\dist\\bin\\next dev -p 3000",
    "node C:\\dev\\mandati\\node_modules\\.pnpm\\next@16.5.0_x\\node_modules\\next\\dist\\server\\lib\\start-server.js",
  ];
  for (const c of ours) assert.equal(isStackProcess(c, root, "win32"), true, c);
  const others = [
    "node C:\\dev\\mandati-k1\\services\\gateway\\src\\server.ts",
    "node --watch src/server.ts",
    "node C:\\dev\\mandati\\redteam\\run.ts",
    "node C:\\other\\services\\gateway\\src\\server.ts",
  ];
  for (const c of others) assert.equal(isStackProcess(c, root, "win32"), false, c);
  assert.equal(isStackProcess("node /home/n/mandati/services/agent/src/server.ts", "/home/n/mandati", "linux"), true);
});

test("HOST: loopback by default, wildcard is reached through loopback", () => {
  assert.equal(bindHost({}), "127.0.0.1");
  assert.equal(bindHost({ HOST: "  " }), "127.0.0.1");
  assert.equal(bindHost({ HOST: "0.0.0.0" }), "0.0.0.0");
  assert.equal(urlHost("0.0.0.0"), "127.0.0.1");
  assert.equal(urlHost("::"), "[::1]");
});

test("health refuses another program on the port; portBusy sees a listener", async () => {
  const server = createServer((_q, res) => res.end(JSON.stringify({ ok: true, service: "gateway", mode: "real" })));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  try {
    assert.equal(await portBusy(port), true);
    assert.equal((await health("127.0.0.1", port, "gateway")).mode, "real");
    assert.match((await health("127.0.0.1", port, "agent")).problem ?? "", /answers as "gateway"/);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
  assert.equal(await portBusy(port), false);
});

test("pnpm version against the pin; control characters are stripped from foreign text", () => {
  assert.equal(checkPnpm("12.26.0", "12.26.0").status, "PASS");
  assert.equal(checkPnpm("12.30.1", "12.26.0").status, "PASS");
  assert.equal(checkPnpm("9.1.0", "12.26.0").status, "FAIL");
  assert.match(checkPnpm(null, "12.26.0").fix ?? "", /npm install -g pnpm@12\.26\.0/);
  assert.equal(plain("a\x1b[31mb\u200bc"), "a [31mb c");
});
