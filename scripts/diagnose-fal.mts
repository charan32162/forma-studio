import { createFalClient, type AgentResponseView } from "@fal-ai/client";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { digest } from "../lib/server/store.ts";
import { planSchema } from "../lib/server/agent.ts";
import { perfumeTest } from "../lib/supervised.ts";
import { promptIssue } from "../lib/models.ts";

export function readOnlyAgent(key: string, transport: typeof fetch = fetch) {
  return createFalClient({
    credentials: key,
    retry: { maxRetries: 0 },
    fetch: async (url, init) => {
      const u = new URL(String(url));
      if (
        init?.method !== "GET" ||
        init.body ||
        u.origin !== "https://fal.ai" ||
        !u.pathname.startsWith("/api/agent-v2/sdk/")
      )
        throw Error("Read only");
      return transport(url, { ...init, redirect: "error" });
    },
  }).agent;
}
const options = { timeoutMs: 12000 };
const numeric = (v: unknown) => (typeof v === "number" ? v : null);
function describe(raw: unknown) {
  const result = planSchema.safeParse(raw);
  const fields = raw as {
    revision?: number;
    data?: {
      steps?: {
        label?: string;
        endpoint_id?: string;
        model_pinned?: boolean;
        requires_approval?: boolean;
      }[];
    };
  };
  const steps = fields?.data?.steps,
    step = steps?.[0],
    label = step?.label?.trim() ?? "";
  return {
    schema: result.success,
    revision: numeric(fields?.revision),
    steps: steps?.length,
    labelLength: label.length,
    schnell: step?.endpoint_id === perfumeTest.model,
    pinned: step?.model_pinned === true,
    approvalRequired: step?.requires_approval === true,
    negativeInstructions: /no (?:batch|retry)/i.test(label),
    promptFilterBlocked: !!promptIssue(label.replaceAll(perfumeTest.model, "")),
  };
}
function plans(r: AgentResponseView) {
  return r.output
    .flatMap((o) =>
      o.type === "message"
        ? o.content.filter((c) => c.type === "fal.block" && c.kind === "plan")
        : [],
    )
    .filter((c) => c.type === "fal.block");
}
// Emit structural keys and comparisons only. Never dump tool arguments, prompts or IDs.
function shape(value: unknown, op: string, depth = 0): unknown {
  if (depth > 6) return "...";
  if (Array.isArray(value))
    return { length: value.length, first: shape(value[0], op, depth + 1) };
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([k]) =>
            /^[A-Za-z_]{1,32}$/.test(k) &&
            !/secret|password|credential|token|api_key/i.test(k),
        )
        .slice(0, 40)
        .map(([k, v]) => [k, shape(v, op, depth + 1)]),
    );
  if (value === null || value === undefined) return null;
  if (value === op) return "operation";
  if (value === perfumeTest.model) return "schnell";
  if (value === 1 || value === 512 || value === 0) return value;
  if (typeof value === "string" && value.startsWith("{")) {
    try {
      return shape(JSON.parse(value), op, depth + 1);
    } catch {
      return "string";
    }
  }
  return typeof value;
}
async function main() {
  const env = parseEnv(readFileSync(".env.local", "utf8"));
  if (
    !env.FAL_KEY ||
    (process.env.FAL_KEY && process.env.FAL_KEY !== env.FAL_KEY)
  )
    throw Error();
  const d = new DatabaseSync(
    join(
      process.env.FORMA_DATA_DIR || env.FORMA_DATA_DIR || ".forma",
      "studio.sqlite",
    ),
    { readOnly: true },
  );
  const reservation = d
    .prepare(
      "SELECT plan,revision,stage,owner FROM reviews ORDER BY at DESC LIMIT 1",
    )
    .get();
  if (!reservation) {
    console.log("No local reservation.");
    return;
  }
  const owned = (kind: string, id: string) =>
    !!d
      .prepare("SELECT 1 FROM resources WHERE owner=? AND kind=? AND ref=?")
      .get(reservation.owner, kind, digest(id));
  console.log("Local reservation", {
    revision: numeric(reservation.revision),
    started: reservation.stage === "start",
    approved: reservation.stage === "approve",
  });
  const api = readOnlyAgent(env.FAL_KEY);
  const conversations = await api.conversations.list({ ...options, limit: 50 });
  for (const c of conversations.data.filter((c) =>
    owned("conversation", c.id),
  )) {
    const items = await api.conversations.items.list(c.id, {
      ...options,
      limit: 50,
    });
    const ids = new Set([
      ...c.active_response_ids,
      ...items.data.map((i) => i.response_id),
    ]);
    const views: AgentResponseView[] = [];
    for (const id of ids)
      if (id && owned("response", id)) {
        const view = await api.responses.retrieve(id, options);
        if (view.id === id && view.fal.conversation_id === c.id)
          views.push(view);
      }
    const blocks = views.flatMap(plans);
    for (const i of items.data)
      if (i.type === "output" && i.item.type === "message")
        for (const b of i.item.content)
          if (b.type === "fal.block" && b.kind === "plan") blocks.push(b);
    const original = blocks.find((b) => digest(b.id) === reservation.plan);
    if (!original) continue;
    const plan = await api.plans.retrieve(original.id, {
      conversation: c.id,
      ...options,
    });
    const step = plan.data.steps[0];
    console.log(
      "Plan in response",
      describe(original),
      "Current plan",
      describe(plan),
      "same ID",
      plan.id === original.id,
      "matches reserved revision",
      plan.revision === reservation.revision,
    );
    const queue = await api.queue.retrieve(c.id, options).catch(() => null);
    for (const view of views) {
      const ops = view.output.filter((o) => o.type === "fal.operation");
      const answered = items.data.flatMap((i) =>
        i.response_id === view.id &&
        i.type === "answer" &&
        i.answer.kind === "approval" &&
        i.answer.decision === "approve"
          ? [i.input_request_id]
          : [],
      );
      console.log("Response", {
        approvalAnswers: answered.length,
        completed: view.status === "completed",
        pendingAlreadyAnswered: view.pending_inputs.some((p) =>
          answered.includes(p.id),
        ),
        generationStarted: ops.some(
          (o) =>
            o.kind === "generation" &&
            ["in_progress", "completed"].includes(o.status),
        ),
        active: c.active_response_ids.includes(view.id),
        waiting: view.fal.phase === "waiting_for_input",
        planBlocks: plans(view).length,
        pending: view.pending_inputs.length,
        submissionError: !!view.fal.pending_submission,
        error: !!view.error,
        generationOperations: ops.filter((o) => o.kind === "generation").length,
        images: view.artifacts.filter((a) => a.media_type === "image").length,
      });
      for (const p of view.pending_inputs)
        if (p.kind === "approval") {
          const t = p.target,
            op = ops.find((o) => o.id === t.item_id);
          if (op?.kind === "generation") {
            const r = await api.runs
              .retrieve(op.id, c.id, options)
              .catch(() => null);
            console.log(
              "Run audit",
              JSON.stringify({
                sameStep:
                  plan.data.steps[0]?.id ===
                  (original.data as { steps?: { id: string }[] })?.steps?.[0]
                    ?.id,
                sameLabel:
                  plan.data.steps[0]?.label ===
                  (original.data as { steps?: { label: string }[] })?.steps?.[0]
                    ?.label,
                matchingInput: r?.input_requests.some((i) => i.id === p.id),
                queued: r?.operation.status === "queued",
                sameOperation: r?.operation.id === op.id,
                run: shape(r, op.id),
                pending: shape(p, op.id),
                tools: view.fal.activities
                  ?.flatMap((a) =>
                    a.kind === "tool"
                      ? [
                          {
                            args: shape(a.arguments, op.id),
                            output: shape(a.output, op.id),
                          },
                        ]
                      : [],
                  )
                  .slice(-4),
                promptMentionsSchnell: p.prompt?.includes(perfumeTest.model),
              }),
            );
          }
          const q = queue?.items.filter(
            (i) =>
              i.planStep?.planBlockId === plan.id &&
              i.planStep?.planStepId === step?.id,
          );
          console.log("Approval", {
            pending: p.status === "pending",
            canApprove: p.accepted_answers.includes("approve"),
            expired: !!p.expires_at && Date.parse(p.expires_at) <= Date.now(),
            listed: view.fal.pending_input_ids.includes(p.id),
            revision: numeric(t.revision),
            targetPlan: t.item_id === plan.id,
            targetStep: t.item_id === step?.id,
            targetResponse: t.item_id === view.id,
            targetOperation: !!op,
            operationRevision: numeric(op?.revision),
            operationGeneration: op?.kind === "generation",
            targetMessage: view.output.some(
              (o) => o.type === "message" && o.id === t.item_id,
            ),
            targetBlock: view.output.some(
              (o) =>
                o.type === "message" &&
                o.content.some(
                  (b) => b.type === "fal.block" && b.id === t.item_id,
                ),
            ),
            matchingQueueSteps: q?.length,
            targetTurn: q?.some((i) => i.turnId === t.item_id),
            targetExecution: q?.some(
              (i) => i.planStep?.planExecutionId === t.item_id,
            ),
          });
        }
    }
    const summary = await api.conversations
      .generationSummary(c.id, options)
      .catch(() => null);
    console.log(
      "Conversation totals",
      summary
        ? {
            images: numeric(summary.counts.image),
            priced: numeric(summary.pricedRequestCount),
            unpriced: numeric(summary.unpricedRequestCount),
            nanoUSD: numeric(summary.totalCostNanoUsd),
          }
        : "unavailable",
    );
    return;
  }
  console.log("No matching plan found in recent owned conversations.");
}
if (import.meta.main)
  main().catch((e: unknown) => {
    console.log(
      "Read-only check incomplete. Check DNS, Agent access and local database. HTTP status",
      numeric((e as { status?: number })?.status),
    );
    process.exitCode = 1;
  });
