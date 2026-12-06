// GET /api/status -> what is real, mock or down right now. Always 200, so a service that is off does not
// fill the browser console with errors.
import { readStack } from "../../../lib/status.ts";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return Response.json(await readStack(), { headers: { "cache-control": "no-store" } });
}
