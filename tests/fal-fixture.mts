// This module is loaded only into a test child. Nothing here imports the app route.
import { appendFileSync, existsSync } from "node:fs";
import { join, dirname, basename, resolve } from "node:path";
import { tmpdir } from "node:os";
import { db, remember, reserve } from "../lib/server/store.ts";
import { ownerId } from "../lib/server/auth.ts";
import { perfumeTest, testSize } from "../lib/supervised.ts";
const root = process.env.FORMA_DATA_DIR!;
if (
  process.env.FAL_KEY !== "offline-transport-fixture" ||
  dirname(resolve(root)) !== resolve(tmpdir()) ||
  !basename(root).startsWith("forma-route-")
)
  throw Error("Refusing non-fixture environment");
const log = join(root, "calls.txt");
const owner = ownerId();
db();
remember(owner, "response", "draft");
remember(owner, "response", "run");
remember(owner, "conversation", "c");
const normal = process.env.FORMA_SUPERVISED !== "1";
if (!normal) reserve(owner, "p", 2, "start", false);
const step = {
  id: "s",
  endpoint_id: perfumeTest.model,
  model_pinned: true,
  requires_approval: true,
  label: "One 512 x 512 image. No batch. No retry.",
};
const plan = {
  type: "fal.block",
  kind: "plan",
  id: "p",
  revision: 2,
  data: { steps: [step] },
  fallback_text: "Perfume",
};
const input = {
  type: "fal.input_request",
  kind: "approval",
  id: "i",
  status: "pending",
  prompt: "Review",
  accepted_answers: ["approve", "reject"],
  target: { item_id: "held", revision: 1 },
};
const waiting = {
  id: "run",
  status: "in_progress",
  fal: {
    conversation_id: "c",
    phase: "waiting_for_input",
    sequence_number: 4,
    final_artifact_ids: [],
    pending_input_ids: ["i"],
  },
  output: [input],
  usage: null,
  error: null,
};
const conversation = { id: "c", active_response_ids: ["run"] };
const queue = {
  active_turn_ids: [],
  items: [
    {
      turnId: "held",
      requiresApproval: true,
      kind: "continuation",
      planStep: {
        planBlockId: "p",
        planStepId: "s",
        planExecutionId: "exec",
        planStepOrder: 1,
      },
    },
  ],
};
const operation = {
  type: "fal.operation",
  kind: "generation",
  name: perfumeTest.model,
  id: "op",
  status: "queued",
  artifact_ids: [],
  error: null,
};
const second = { ...input, id: "cost", target: { item_id: "op", revision: 0 } };
const cost = {
  ...waiting,
  fal: {
    ...waiting.fal,
    sequence_number: 6,
    pending_input_ids: ["cost"],
    activities: [
      {
        kind: "tool",
        arguments: {},
        output: { runId: "op", attempt: 1, requestId: null },
      },
    ],
  },
  output: [operation, second],
};
const after = {
  ...plan,
  revision: 3,
  data: { steps: [{ ...step, requires_approval: false }] },
};
const audit = () => existsSync(join(root, "cost"));
let answered = false,
  charged = false;
globalThis.fetch = async (resource, init) => {
  const u = new URL(
    resource instanceof Request ? resource.url : String(resource),
  );
  const path = u.pathname.split("/api/agent-v2/sdk/")[1];
  if (u.origin !== "https://fal.ai" || !path)
    throw Error("External traffic disabled");
  const method = init?.method || "GET";
  appendFileSync(log, method + " " + path + "\n");
  if (normal && method === "POST" && path === "responses")
    return Response.json({
      ...waiting,
      id: "draft",
      status: "completed",
      fal: { ...waiting.fal, phase: "finished", pending_input_ids: [] },
      output: [
        {
          type: "message",
          id: "msg",
          role: "assistant",
          status: "completed",
          content: [plan],
        },
      ],
    });
  if (normal && path === "agent/settings/conversations/c" && method === "PATCH")
    return Response.json(JSON.parse(String(init?.body)).settings);
  if (normal && method === "POST" && path === "agent/plans/p/run")
    return Response.json(waiting);
  if (method === "POST" && path === "responses/run/input" && !answered) {
    const body = JSON.parse(String(init?.body));
    if (
      body.input_request_id !== "i" ||
      body.answer?.decision !== "approve" ||
      body.answer?.kind !== "approval"
    )
      throw Error("Wrong checkpoint");
    answered = true;
    // Regression: approval acknowledgement still carries the input and NO plan.
    return Response.json(waiting);
  }
  if (
    method === "POST" &&
    path === "agent/runs/op/answer" &&
    answered &&
    audit() &&
    !charged &&
    u.searchParams.get("conversation") === "c"
  ) {
    const body = JSON.parse(String(init?.body));
    if (body.input_request_id !== "cost" || body.decision !== "approve")
      throw Error("Wrong cost input");
    charged = true;
    return Response.json({
      submittedCount: 1,
      failedCount: 0,
      cancelledCount: 0,
    });
  }
  if (method !== "GET") throw Error("Unexpected write");
  if (path === "conversations")
    return Response.json({ next_cursor: null, data: [conversation] });
  if (path === "conversations/c") return Response.json(conversation);
  if (path === "conversations/c/items")
    return Response.json({
      data: [
        {
          type: "output",
          response_id: "draft",
          item: {
            type: "message",
            content: [
              {
                ...plan,
                revision: 1,
                data: { steps: [{ ...step, model_pinned: false }] },
              },
            ],
          },
        },
        {
          type: "answer",
          response_id: "run",
          input_request_id: "i",
          answer: { kind: "approval", decision: "approve" },
        },
      ],
      next_cursor: null,
    });
  if (path === "agent/runs/op" && u.searchParams.get("conversation") === "c")
    return Response.json({
      operation,
      artifacts: [],
      input_requests: [second],
    });
  if (path === "agent/queues/c")
    return Response.json(audit() ? { items: [], active_turn_ids: [] } : queue);
  if (path === "agent/plans/p" && u.searchParams.get("conversation") === "c")
    return Response.json(audit() ? after : plan);
  if (path === "agent/settings/conversations/c")
    return Response.json({
      version: 1,
      revision: 8,
      reviewBeforeGenerating: true,
      groups: {
        "text-to-image": {
          model: perfumeTest.model,
          fields: {
            num_images: { value: 1, sourceEndpointId: perfumeTest.model },
            image_size: testSize,
          },
        },
      },
    });
  if (path === "responses/run") {
    if (charged)
      return Response.json({
        ...waiting,
        status: "completed",
        fal: {
          ...waiting.fal,
          phase: "finished",
          pending_input_ids: [],
          sequence_number: 8,
          final_artifact_ids: ["img"],
        },
        output: [
          {
            type: "message",
            id: "stale",
            role: "assistant",
            status: "completed",
            content: [
              {
                type: "output_text",
                text: "Waiting for approval",
                annotations: [],
              },
            ],
          },
          {
            type: "fal.artifact",
            kind: "media",
            id: "img",
            media_type: "image",
            revision: 1,
            files: [
              {
                url: "https://fixture.invalid/test.png",
                role: "main",
                mime_type: "image/png",
              },
            ],
          },
        ],
      });
    return Response.json(audit() ? cost : waiting);
  }
  throw Error("Unexpected SDK read");
};
