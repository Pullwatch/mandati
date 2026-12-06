// POST /api/attack-lab/run { scenario } -> RunResult. Only a scenario name comes from the browser: the
// lab picks every mandate, amount and id itself, so it can never be aimed at a real user's mandate.
import { z } from "zod";
import { ScenarioId } from "../../../../lib/attacklab/contracts.ts";
import { runScenario } from "../../../../lib/attacklab/scenarios.ts";

export const dynamic = "force-dynamic";

const Body = z.object({ scenario: ScenarioId }).strict();

const error = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });

export async function POST(request: Request): Promise<Response> {
  // A JSON content type forces a CORS preflight, so other sites cannot fire attacks from a visitor's browser.
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return error(400, "INVALID_INPUT", "content-type must be application/json");
  }
  const body = Body.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return error(400, "INVALID_INPUT", "body must be { scenario: <known scenario> }");
  return Response.json(await runScenario(body.data.scenario));
}
