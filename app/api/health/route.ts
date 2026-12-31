import { db } from "../../../lib/server/store.ts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Railway probes do not use the public hostname. Return no account or usage data.
export function GET() {
  let ok = false;
  try {
    ok = db().prepare("SELECT 1 AS ready").get()?.ready === 1;
  } catch {
    // Exclude filesystem paths and database errors from the public response.
  }
  return Response.json(
    { ok },
    {
      status: ok ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
