// Typecheck every TypeScript project with the compiler apps/web already depends on (5.6): no new dependency.
//   pnpm typecheck
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { ROOT } from "./lib.ts";

export const PROJECTS = [
  "packages/shared",
  "services/gateway",
  "services/approver-bot",
  "services/solana-adapter",
  "services/tbc-sim",
  "services/tbc-adapter",
  "services/merchants",
  "services/agent",
  "apps/web",
  "scripts/dev",
] as const;

export type Typecheck = { project: string; ok: boolean; errors: string[] };

export function typecheck(projects: readonly string[] = PROJECTS): Typecheck[] {
  const webRequire = createRequire(path.join(ROOT, "apps", "web", "package.json"));
  const ts = webRequire("typescript") as any;
  // Next generates route types that apps/web's tsconfig includes; the file is not in git.
  if (projects.includes("apps/web")) {
    spawnSync(process.execPath, [path.join(ROOT, "apps", "web", "node_modules", "next", "dist", "bin", "next"), "typegen"], { cwd: path.join(ROOT, "apps", "web"), stdio: "ignore" });
  }
  return projects.map((project) => {
    const dir = path.join(ROOT, project);
    const read = ts.readConfigFile(path.join(dir, "tsconfig.json"), ts.sys.readFile);
    if (read.error) return { project, ok: false, errors: [ts.flattenDiagnosticMessageText(read.error.messageText, "\n")] };
    // TypeScript 5.6 predates this option. Node refuses non-erasable syntax when the tests run anyway.
    delete read.config.compilerOptions?.erasableSyntaxOnly;
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, dir, {}, path.join(dir, "tsconfig.json"));
    const options = { ...parsed.options, noEmit: true, skipLibCheck: true };
    // The services declare no @types/node of their own: use the copy apps/web installs.
    if (project !== "apps/web") Object.assign(options, { typeRoots: [path.join(ROOT, "apps", "web", "node_modules", "@types")], types: ["node"] });
    const program = ts.createProgram(parsed.fileNames, options);
    const errors = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)].map((d: any) => {
      const message = ts.flattenDiagnosticMessageText(d.messageText, " ");
      if (!d.file) return `TS${d.code} ${message}`;
      const { line } = d.file.getLineAndCharacterOfPosition(d.start);
      return `${path.relative(ROOT, d.file.fileName).replaceAll("\\", "/")}:${line + 1} TS${d.code} ${message}`;
    });
    return { project, ok: errors.length === 0, errors };
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const results = typecheck();
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.project}${r.ok ? "" : `  (${r.errors.length} error(s))`}`);
    for (const e of r.errors.slice(0, 25)) console.log(`      ${e.slice(0, 260)}`);
  }
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
