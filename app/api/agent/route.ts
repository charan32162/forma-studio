import { matchesTest } from "../../../lib/supervised.ts";
import { ownerId, sessionId } from "../../../lib/server/auth.ts";
import { owns, remember, take } from "../../../lib/server/store.ts";
import { commandSchema, type Packet } from "../../../lib/protocol.ts";
import { planningAgent, requestError } from "../../../lib/server/agent.ts";
import { workflow, WorkflowError } from "../../../lib/server/workflow.ts";
import { guard, problem, readBytes } from "../../../lib/server/http.ts";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const blocked = guard(req, "agent");
  if (blocked) return blocked;
  const bytes = await readBytes(req, 192 * 1024);
  if (!bytes) return problem("Request too large.", 413);
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return problem("Invalid JSON.");
  }
  const command = commandSchema.safeParse(data);
  if (!command.success)
    return problem(
      "Check the prompt and approved image model. Use one reference for editing.",
    );
  const owner = ownerId(),
    sid = sessionId(req.headers);
  if (!sid) return problem("Sign in again.", 401);
  let cmd = command.data;
  const only = process.env.FORMA_RECOVER_ONLY === "1";
  if (only && !["resume", "confirm", "recover"].includes(cmd.action))
    return problem("Only the existing approval can be reviewed.", 403);
  if (cmd.action === "recover") {
    if (!only || process.env.FORMA_SUPERVISED !== "1")
      return problem("Recovery mode is disabled.", 403);
    try {
      const page = await planningAgent().conversations.list({
        limit: 50,
        signal: req.signal,
        timeoutMs: 12000,
      });
      const ids = page.data
        .filter((c) => owns(owner, "conversation", c.id))
        .flatMap((c) =>
          c.active_response_ids.filter((id) => owns(owner, "response", id)),
        );
      if (ids.length !== 1)
        return problem(
          "Could not identify one active response. Open the original conversation to check its status.",
          409,
        );
      cmd = { action: "resume", response: ids[0] };
    } catch {
      return problem(
        "Could not check the active conversation. No approval was sent.",
        502,
      );
    }
  }
  const checked = cmd;
  if (cmd.action === "create") {
    if (process.env.FORMA_ORIGIN && (cmd.image || cmd.artifact))
      return problem("Reference editing is disabled in this workspace.", 403);
    if (process.env.FORMA_SUPERVISED === "1" && !matchesTest(cmd))
      return problem("Only the supervised FLUX Schnell brief is enabled.", 403);
    if (
      (cmd.conversation && !owns(owner, "conversation", cmd.conversation)) ||
      (cmd.artifact && !owns(owner, "artifact", cmd.artifact))
    )
      return problem("Unknown reference.", 403);
    if (!take("brief", 12, 60000) || !take("planning", 50, 86400000))
      return problem("Brief limit reached.", 429);
  } else if (!owns(owner, "response", cmd.response))
    return problem("Unknown response.", 403);
  const abort = new AbortController();
  const signal = AbortSignal.any([req.signal, abort.signal]);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      function send(packet: Packet) {
        if (signal.aborted) return;
        const json = JSON.stringify(packet);
        const key = process.env.FAL_KEY?.trim();
        if (key && json.includes(key))
          throw new WorkflowError(
            "A private value was removed from the response.",
          );
        controller.enqueue(encoder.encode(json + "\n"));
      }
      try {
        for await (const value of workflow(checked, signal, sid, owner)) {
          remember(owner, "response", value.id);
          remember(owner, "conversation", value.conversation);
          for (const item of value.media) remember(owner, "artifact", item.id);
          send({ type: "snapshot", value });
        }
        send({ type: "done" });
      } catch (cause) {
        send({
          type: "error",
          ...(cause instanceof WorkflowError
            ? { message: cause.message, terminal: true }
            : requestError(cause)),
          ...(cmd.action === "confirm" ? { terminal: true } : {}),
        });
      } finally {
        if (!abort.signal.aborted) controller.close();
      }
    },
    cancel() {
      abort.abort();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
