// `pnpm doctor`: preflight checks. Plain .mjs first, so an old Node still gets a clear answer.
import process from "node:process";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.log(`FAIL  node ${process.versions.node}: 22.18 or newer is needed\n      fix: install Node 22 LTS or newer from https://nodejs.org, then run pnpm doctor again`);
  process.exit(1);
}
const { main } = await import("./doctor-checks.ts");
process.exit(await main(process.argv.slice(2)));
