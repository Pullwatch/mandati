// POST /api/versus { case } -> VersusResult. Only a case name comes from the browser: the server picks
// every mandate, amount and id itself, so it can never be aimed at a real user's mandate.
import { z } from "zod";
import { CaseId } from "../../../lib/versus/contracts.ts";
import { runCase } from "../../../lib/versus/scenarios.ts";

export const dynamic = "force-dynamic";

const Body = z.object({ case: CaseId }).strict();

const error = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });

export async function POST(request: Request): Promise<Response> {
  // A JSON content type forces a CORS preflight, so other sites cannot fire this from a visitor's browser.
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return error(400, "INVALID_INPUT", "content-type must be application/json");
  }
  const body = Body.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return error(400, "INVALID_INPUT", "body must be { case: <known case> }");
  return Response.json(await runCase(body.data.case));
}
