import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";
import { hostedRedirects } from "./lib/hostedRoutes.ts";

const repoRoot = path.join(process.cwd(), "..", "..");
// Like the services, the web app reads the root .env (NEXT_PUBLIC_* service URLs).
const envFile = path.join(repoRoot, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const config: NextConfig = {
  transpilePackages: ["@mandati/shared"],
  turbopack: { root: repoRoot },
  outputFileTracingRoot: repoRoot,
  // Hosted demo (Vercel, web only): "/" opens the phone demo; pages that need the local stack show a notice.
  async redirects() {
    return hostedRedirects(process.env.NEXT_PUBLIC_HOSTED_DEMO === "1");
  },
  async headers() {
    return [{ source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }] }];
  },
};

export default config;
