import { validOrigin, revoke } from "../../../../lib/server/auth.ts";
import { problem } from "../../../../lib/server/http.ts";
export async function POST(req: Request) {
  if (!validOrigin(req)) return problem("Request denied.", 403);
  return new Response(null, {
    status: 204,
    headers: { "Set-Cookie": revoke(req.headers), "Cache-Control": "no-store" },
  });
}
