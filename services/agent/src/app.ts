// Agent HTTP API (docs/API.md).
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { MandateId } from "@mandati/shared";
import { createRunStore, executeRun } from "./runs.ts";
import type { RunDeps } from "./runs.ts";

const RunRequest = z.object({ mandateId: MandateId, request: z.string().trim().min(1).max(1000) }).strict();

export function createApp(deps: RunDeps) {
  const runs = createRunStore();
  const app = new Hono();
  const fail = (c: Context, status: 400 | 404 | 500 | 502, code: string, message: string) => c.json({ error: { code, message } }, status);

  app.get("/health", (c) =>
    c.json({ ok: true, service: "agent", mode: "real", extractor: deps.llm?.extractor ? "api" : "rules", planner: deps.llm?.planner ? "api" : "rules" }),
  );

  app.post("/runs", async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return fail(c, 400, "INVALID_JSON", "body is not valid JSON");
    }
    const body = RunRequest.safeParse(raw);
    if (!body.success) return fail(c, 400, "INVALID_INPUT", z.prettifyError(body.error));
    const { mandateId, request } = body.data;

    let view;
    try {
      view = await deps.gateway.getMandate(mandateId);
    } catch (e) {
      console.error("[agent] Gateway lookup failed:", e instanceof Error ? e.message : e);
      return fail(c, 502, "GATEWAY_UNAVAILABLE", "could not read the mandate from the Gateway");
    }
    if (!view) return fail(c, 404, "MANDATE_NOT_FOUND", `unknown mandate ${mandateId}`);

    const run = runs.create(mandateId);
    void executeRun(run, request, view, deps);
    return c.json({ runId: run.runId, status: "planning" }, 201);
  });

  app.get("/runs/:runId", (c) => {
    const run = runs.get(c.req.param("runId"));
    return run ? c.json(run) : fail(c, 404, "RUN_NOT_FOUND", "unknown run");
  });

  app.notFound((c) => fail(c, 404, "NOT_FOUND", `${c.req.method} ${c.req.path} does not exist`));
  app.onError((err, c) => {
    console.error("[agent]", err);
    return fail(c, 500, "INTERNAL", "internal error");
  });

  return app;
}
