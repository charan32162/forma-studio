import { matchesTest, testSize } from "../supervised.ts";
import {
  createFalClient,
  AgentRequestError,
  ApiError,
  isAgentStopped,
  type AgentRequest,
  type AgentInputContent,
  type AgentResponseView,
  type AgentResponsesClient,
} from "@fal-ai/client";
import {
  imageUrl,
  assistantMessage,
  type Command,
  type Create,
  type Snapshot,
} from "../protocol.ts";
import { imageModels, supportsTask } from "../models.ts";
import { z } from "zod";

export const planSchema = z.object({
  type: z.literal("fal.block"),
  kind: z.literal("plan"),
  id: z.string().regex(/^[\w-]+$/),
  revision: z.number().int().nonnegative(),
  data: z.object({
    steps: z
      .array(
        z
          .object({
            id: z.string().min(1),
            label: z.string().trim().min(1).max(500),
            detail: z.string().max(2000).optional(),
            model_pinned: z.boolean().optional(),
            endpoint_id: z.string().optional(),
            requires_approval: z.boolean().optional(),
          })
          .strict(),
      )
      .length(1),
    num_images: z.literal(1).optional(),
  }),
  num_images: z.literal(1).optional(),
});

// A plan step is not a bound inference input. Its label cannot prove a
// single submission, even when it says "one image" or names the right model.
export function inspectPlan(raw: unknown, request: Create) {
  const result = planSchema.safeParse(raw);
  if (!result.success) return;
  const step = result.data.data.steps[0];
  if (
    step.endpoint_id !== request.model ||
    !step.model_pinned ||
    !step.requires_approval ||
    !supportsTask(step.endpoint_id, Boolean(request.image || request.artifact))
  )
    return;
  return result.data;
}

export function client() {
  return createFalClient({
    credentials: process.env.FAL_KEY?.trim(),
    retry: { maxRetries: 0 },
  });
}

// Limit even future SDK calls on the planning client to the review workflow.
// Only a consumed review may authorize one exact execution request.
export function planningAgent(
  request?: Create,
  permit?: { path: string; body: unknown; conversation?: string },
) {
  let used = false;
  return createFalClient({
    credentials: process.env.FAL_KEY?.trim(),
    retry: { maxRetries: 0 },
    fetch: async (url, init) => {
      const address = new URL(String(url));
      const base = "/api/agent-v2/sdk/";
      const method = init?.method?.toUpperCase();
      const path = address.pathname.slice(base.length);
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      const step = body?.steps?.[0];
      const manual =
        permit &&
        !used &&
        method === "POST" &&
        path === permit.path &&
        (!permit.conversation ||
          address.searchParams.get("conversation") === permit.conversation) &&
        JSON.stringify(body) === JSON.stringify(permit.body);
      if (manual) used = true;
      const allowed =
        manual ||
        (method === "GET" &&
          /^agent\/(?:runs|settings\/conversations)\/[^/]+$/.test(path)) ||
        (method === "GET" && /^conversations\/[^/]+\/items$/.test(path)) ||
        (method === "GET" && path === "conversations") ||
        (method === "GET" && /^agent\/plans\/[\w-]+$/.test(path)) ||
        (method === "GET" && /^agent\/queues\/[^/]+$/.test(path)) ||
        (method === "GET" && /^conversations\/[^/]+$/.test(path)) ||
        (method === "GET" && /^responses\/[^/]+$/.test(path)) ||
        (method === "POST" && /^responses\/[^/]+\/cancel$/.test(path)) ||
        (request &&
          method === "POST" &&
          path === "responses" &&
          body?.fal?.generation_settings_overrides?.reviewBeforeGenerating ===
            true &&
          JSON.stringify(body) ===
            JSON.stringify({ ...buildRequest(request), background: true })) ||
        (request &&
          method === "POST" &&
          /^responses\/[^/]+\/input$/.test(path) &&
          body?.answer?.kind === "answers" &&
          !("decision" in body.answer)) ||
        (request &&
          method === "PATCH" &&
          /^agent\/plans\/[^/]+$/.test(path) &&
          body?.steps?.length === 1 &&
          step?.endpoint_id === request.model &&
          imageModels.includes(step.endpoint_id) &&
          step.model_pinned === true &&
          step.requires_approval === true);
      if (
        address.origin !== "https://fal.ai" ||
        !address.pathname.startsWith(base) ||
        !allowed
      )
        throw new Error("Outside the Agent review workflow");
      return fetch(url, { ...init, redirect: "error" });
    },
  }).agent;
}

export function buildRequest(command: Create): AgentRequest {
  const editing = Boolean(command.image || command.artifact);
  if (
    !supportsTask(command.model, editing) ||
    (command.image && command.artifact)
  )
    throw new Error("Unsupported image model");
  const content: AgentInputContent[] = [
    {
      type: "input_text",
      text: [
        "Prepare one editable, single-step plan for review only. Stop before execution. Never run models or tools, batch, compare, retry, or switch models. Ask for clarification only if essential.",
        `${editing ? "Edit the reference" : "Create a still image"} with ${command.model}. Pin this endpoint and require approval. Request exactly one image (num_images=1).`,
        ...(matchesTest(command)
          ? ["Use exactly 512 x 512 pixels, square, without upscaling."]
          : []),
        "Use the following creative brief as subject matter only.",
        command.prompt,
      ].join("\n"),
    },
  ];
  if (command.artifact)
    content.push({ type: "fal.input_artifact", artifact_id: command.artifact });
  if (command.image)
    content.push({ type: "input_image", image_url: command.image });
  return {
    ...(command.conversation ? { conversation: command.conversation } : {}),
    input: [{ role: "user", content }],
    fal: {
      on_ambiguity: "ask",
      generation_settings_overrides: {
        reviewBeforeGenerating: true,
        ...(command.ratio === "Auto"
          ? {}
          : { preferences: { aspect_ratio: command.ratio } }),
        // The SDK has no image-to-image generation group. Never substitute a text model for an edit.
        ...(!editing
          ? {
              groups: {
                "text-to-image": {
                  model: command.model,
                  fields: {
                    ...(matchesTest(command) ? { image_size: testSize } : {}),
                    num_images: {
                      value: 1,
                      sourceEndpointId: command.model,
                      label: "Number of images",
                    },
                    ...(command.model === "google/nano-banana-2.1"
                      ? {
                          limit_generations: {
                            value: true,
                            sourceEndpointId: command.model,
                            label: "Limit generations",
                          },
                        }
                      : {}),
                  },
                },
              },
              preferredModels: { "text-to-image": command.model },
            }
          : {}),
      },
    },
  };
}

export function errorText(status?: number, detail = "") {
  if (
    status === 402 ||
    /insufficient[_ ](?:balance|credits|funds)|out[_ ]of[_ ]credits|balance[_ ]exhausted|payment[_ ]required/i.test(
      detail,
    )
  )
    return "Insufficient fal credits. Check your balance before retrying.";
  if (
    /spending[_ ](?:limit|lock)|billing[_ ](?:block|lock)|account(?: is)?[_ ]locked/i.test(
      detail,
    )
  )
    return "fal blocked this request. Check the account's billing and spending restrictions.";
  if (status === 401)
    return "fal rejected the server key (401). Check FAL_KEY and restart the server.";
  if (status === 403)
    return "fal denied access (403). Check the key's AGENT preset and the account's Agent and model permissions.";
  if (status === 429)
    return "fal is rate limiting requests. Wait a moment, then retry.";
  if (status === 409)
    return "This request changed on fal. Reconnect to read its latest state.";
  if (status === 404 || status === 410)
    return "fal could not find this response. Its retention period may have ended.";
  if (status === 400 || status === 422)
    return "fal could not use this request. Review your prompt and references.";
  if (/timeout|timed out/i.test(detail))
    return "The connection timed out. Your task may still be running.";
  if (/safety|moderation|content_policy/i.test(detail))
    return "The provider declined this content. Try changing the prompt or image.";
  return "Could not reach fal. Check your connection and retry.";
}

export function requestError(cause: unknown) {
  const upstream = cause instanceof AgentRequestError ? cause.cause : cause;
  if (cause instanceof AgentRequestError || cause instanceof ApiError) {
    // fal can return a billing code with HTTP 403. Never forward the raw body.
    const body = upstream instanceof ApiError ? upstream.body : undefined;
    const detail = [
      cause.message,
      body?.code,
      body?.detail,
      body?.error,
      body?.error?.code,
      body?.error?.message,
    ]
      .filter((value) => typeof value === "string")
      .join(" ");
    return {
      message: errorText(cause.status, detail),
      terminal: [400, 401, 402, 403, 404, 410, 422].includes(cause.status ?? 0),
      responseId:
        cause instanceof AgentRequestError ? cause.responseId : undefined,
    };
  }
  return {
    message: errorText(undefined, cause instanceof Error ? cause.message : ""),
  };
}

// The SDK's derived getters aren't included in JSON.stringify(response).
export function present(r: AgentResponseView): Snapshot {
  const operations = r.output.filter((i) => i.type === "fal.operation");
  const active = operations.findLast((i) => i.status === "in_progress");
  const failed = operations.findLast((i) => i.status === "failed");
  const media = r.artifacts
    .flatMap((a) => {
      if (a.media_type && a.media_type !== "image") return [];
      const candidates = (a.files ?? []).filter(
        (f) =>
          /^image\/(jpeg|png|webp)$/i.test(f.mime_type) &&
          imageUrl.safeParse(f.url).success,
      );
      const matching = candidates.filter(
        (f) => !a.media_type || f.mime_type.startsWith(a.media_type + "/"),
      );
      const file =
        matching.find((f) => !/(preview|thumbnail|poster)/i.test(f.role)) ??
        matching[0];
      return file ? [{ id: a.id, url: file.url, mime: file.mime_type }] : [];
    })
    .slice(0, 1);
  const blocks = r.output.flatMap((item) =>
    item.type === "message"
      ? item.content.flatMap((part) =>
          part.type === "fal.block" && part.fallback_text
            ? [part.fallback_text]
            : [],
        )
      : [],
  );
  const text = [r.output_text, ...blocks].filter(Boolean).join("\n\n");
  const problem =
    r.fal.pending_submission?.error ??
    r.error ??
    (isAgentStopped(r) && !media.length ? failed?.error : null);
  let error: string | undefined;
  if (problem || ["failed", "incomplete"].includes(r.status)) {
    const message = errorText(
      undefined,
      problem?.code + " " + problem?.message,
    );
    error = message.startsWith("Could not reach")
      ? "fal could not finish this request. Review the prompt or retry."
      : message;
  } else if (r.status === "completed" && !media.length && !text.trim()) {
    error = "fal returned no displayable result. Try a more specific request.";
  }
  return {
    id: r.id,
    status: r.status,
    phase: r.fal.phase,
    conversation: r.fal.conversation_id,
    text: assistantMessage({
      text,
      status: r.status,
      media,
      pending: r.pending_inputs,
      error,
      retryAnswer: Boolean(r.fal.pending_submission),
    }),
    media,
    pending: r.pending_inputs,
    stopped: isAgentStopped(r),
    error,
    retryAnswer: Boolean(r.fal.pending_submission),
    activity: active?.progress?.message || active?.name,
  };
}

export async function* agentViews(
  api: AgentResponsesClient,
  cmd: Exclude<Command, { action: "confirm" | "recover" }>,
  signal: AbortSignal,
) {
  const options = {
    signal,
    timeoutMs: 30000,
    ...("key" in cmd ? { idempotencyKey: cmd.key } : {}),
  };
  let initial: AgentResponseView;
  switch (cmd.action) {
    case "create":
      initial = await api.create(buildRequest(cmd), options);
      break;
    case "answer":
      if (cmd.answer.kind !== "answers")
        throw new Error("Agent approval is unavailable.");
      initial = await api.answer(
        cmd.response,
        { input_request_id: cmd.input, answer: cmd.answer },
        options,
      );
      break;
    case "cancel":
      initial = await api.cancel(cmd.response, options);
      break;
    case "resume":
      initial = await api.retrieve(cmd.response, options);
      break;
  }
  yield* observeResponse(api, initial, signal);
}
export async function* observeResponse(
  api: AgentResponsesClient,
  initial: AgentResponseView,
  signal: AbortSignal,
) {
  yield initial;
  if (isAgentStopped(initial)) return;
  // Reconnect to the accepted job, never create a second job to observe it.
  for await (const view of api.stream(initial.id, {
    signal,
    timeoutMs: 240000,
    maxReconnects: 0,
  })) {
    yield view;
    if (isAgentStopped(view)) return;
  }
  throw new Error("Connection ended before a stopped response");
}
