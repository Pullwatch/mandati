// Runs before `pnpm dev`. Plain .mjs so that an old Node can still print why it cannot run the services.
// Creates an empty root .env if there is none: `node --watch --env-file-if-exists` is reported to
// crash on Linux when the file is missing. It never copies or overwrites anything.
import { writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`Mandati needs Node 22.18 or newer (this is ${process.versions.node}). Install it from https://nodejs.org and run again.`);
  process.exit(1);
}

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", ".env");
try {
  writeFileSync(file, "# Local settings, never committed. Names: see .env.example. Empty is fine for the mock demo.\n", { flag: "wx" });
  console.log("[dev] created an empty .env (mock demo needs no settings)");
} catch (e) {
  if (e.code !== "EEXIST") throw e;
}
