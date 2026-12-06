// POST /api/demo/press { approvalId, approve } -> the MOCK Telegram button, for Demo Mode mandates only.
import { PressBody, pressForDemo } from "../../../../lib/demoPress.ts";

export const dynamic = "force-dynamic";

const error = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });

export async function POST(request: Request): Promise<Response> {
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return error(400, "INVALID_INPUT", "content-type must be application/json");
  }
  const body = PressBody.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return error(400, "INVALID_INPUT", "body must be { approvalId, approve }");
  const result = await pressForDemo(body.data);
  return Response.json(result.body, { status: result.status });
}
