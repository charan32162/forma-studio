import { ownerId } from "../../../lib/server/auth.ts";
import { owns } from "../../../lib/server/store.ts";
import { guard, problem, readBytes } from "../../../lib/server/http.ts";
import { client, requestError } from "../../../lib/server/agent.ts";
import { conversationId } from "../../../lib/protocol.ts";

export async function POST(req: Request) {
  const blocked = guard(req, "cost");
  if (blocked) return blocked;
  const bytes = await readBytes(req, 2048);
  const parsed = conversationId.safeParse(
    bytes ? new TextDecoder().decode(bytes) : "",
  );
  if (!parsed.success) return problem("Invalid conversation.");
  try {
    if (!owns(ownerId(), "conversation", parsed.data))
      return problem("Unknown conversation.", 403);
    const summary = await client().agent.conversations.generationSummary(
      parsed.data,
      { signal: req.signal, timeoutMs: 10000 },
    );
    return Response.json(
      {
        usd: summary.totalCostNanoUsd / 1e9,
        priced: summary.pricedRequestCount,
        unpriced: summary.unpricedRequestCount,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return problem(requestError(error).message, 502);
  }
}
