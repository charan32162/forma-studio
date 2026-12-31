import test from "node:test";
import assert from "node:assert/strict";
import { createFalClient, type AgentResponse } from "@fal-ai/client";
import {
  buildRequest,
  agentViews,
  errorText,
  present,
} from "../lib/server/agent.ts";
import {
  commandSchema,
  fileIssue,
  matchesImage,
  type Create,
} from "../lib/protocol.ts";
import { guard, readBytes } from "../lib/server/http.ts";

const create: Create = {
  action: "create",
  prompt: "A ceramic jug",
  ratio: "Auto",
  model: "fal-ai/flux/schnell",
  key: crypto.randomUUID(),
};
const accepted: AgentResponse = {
  id: "r1",
  status: "queued",
  error: null,
  usage: null,
  output: [],
  fal: {
    conversation_id: "c1",
    phase: "queued",
    sequence_number: 0,
    pending_input_ids: [],
    final_artifact_ids: [],
  },
};
const completed: AgentResponse = {
  ...accepted,
  status: "completed",
  fal: { ...accepted.fal, phase: "finished", sequence_number: 1 },
  output: [
    {
      id: "msg",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: "Waiting for approval", annotations: [] }],
    },
    {
      type: "fal.artifact",
      id: "a1",
      kind: "media",
      revision: 1,
      media_type: "image",
      files: [
        {
          role: "preview",
          url: "https://example.org/small.png",
          mime_type: "image/png",
        },
        {
          role: "original",
          url: "https://example.org/jug.png",
          mime_type: "image/png",
        },
      ],
    },
  ],
};
const signal = new AbortController().signal;

test("real SDK accepts a task, reads the cursor and parses an SSE artifact", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const sdk = createFalClient({
    credentials: "test-only",
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).includes("stream=true")) {
        const event = {
          type: "response.completed",
          response_id: "r1",
          sequence_number: 1,
          response: completed,
        };
        return new Response("data: " + JSON.stringify(event) + "\n\n", {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return Response.json(accepted);
    },
  });
  const results = await Array.fromAsync(
    agentViews(sdk.agent.responses, create, signal),
    present,
  );
  assert.equal(calls.filter((c) => c.init?.method === "POST").length, 1);
  assert.equal(
    new Headers(calls[0].init?.headers).get("Idempotency-Key"),
    create.key,
  );
  assert.match(calls[0].url, /agent-v2\/sdk\/responses$/);
  const settings = JSON.parse(String(calls[0].init?.body)).fal
    .generation_settings_overrides;
  assert.equal(settings.reviewBeforeGenerating, true);
  assert.equal(settings.groups["text-to-image"].model, "fal-ai/flux/schnell");
  assert.equal(settings.groups["text-to-image"].fields.num_images.value, 1);
  assert.match(calls.at(-1)!.url, /starting_after=0/);
  assert.equal(results.at(-1)?.media[0].url, "https://example.org/jug.png");
  assert.equal(results.at(-1)?.text, "Your image is ready.");
  assert.equal(results.at(-1)?.stopped, true);
});
test("follow-up carries the conversation, explicit artifact and aspect ratio", () => {
  const request = buildRequest({
    ...create,
    artifact: "a1",
    model: "google/nano-banana-2.1/edit",
    conversation: "c1",
    ratio: "4:3",
  });
  assert.ok(Array.isArray(request.input));
  assert.deepEqual(request.input[0].content[1], {
    type: "fal.input_artifact",
    artifact_id: "a1",
  });
  assert.equal(
    request.fal?.generation_settings_overrides?.reviewBeforeGenerating,
    true,
  );
  assert.equal(request.conversation, "c1");
  assert.equal(
    request.fal?.generation_settings_overrides?.preferences?.aspect_ratio,
    "4:3",
  );
});
test("uploads are referenced as input images", () => {
  const url = "https://example.org/file.jpg";
  const input = buildRequest({
    ...create,
    model: "openai/gpt-image-2/edit",
    image: url,
  }).input;
  assert.ok(Array.isArray(input));
  assert.deepEqual(input[0].content[1], {
    type: "input_image",
    image_url: url,
  });
});
test("resume observes the existing response without new work", async () => {
  const calls: string[] = [];
  const sdk = createFalClient({
    credentials: "test-only",
    fetch: async (url, init) => {
      calls.push(init?.method + " " + url);
      return Response.json(completed);
    },
  });
  const views = await Array.fromAsync(
    agentViews(
      sdk.agent.responses,
      { action: "resume", response: "r1" },
      signal,
    ),
    present,
  );
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^GET .*\/responses\/r1$/);
  assert.equal(views[0].conversation, "c1");
});
test("pending approval stops observation and cannot be submitted by the browser", async () => {
  const pending: AgentResponse = {
    ...accepted,
    status: "in_progress",
    fal: {
      ...accepted.fal,
      phase: "waiting_for_input",
      pending_input_ids: ["q"],
    },
    output: [
      {
        id: "q",
        type: "fal.input_request",
        kind: "approval",
        status: "pending",
        prompt: "Run?",
        target: { item_id: "a", revision: 1 },
        accepted_answers: ["approve", "reject"],
      },
    ],
  };
  const urls: string[] = [];
  const sdk = createFalClient({
    credentials: "test-only",
    fetch: async (url) => {
      urls.push(String(url));
      return Response.json(urls.length === 1 ? pending : completed);
    },
  });
  const result = await Array.fromAsync(
    agentViews(sdk.agent.responses, create, signal),
    present,
  );
  assert.equal(result[0].pending[0].kind, "approval");
  assert.ok(result[0].stopped);
  assert.equal(
    commandSchema.safeParse({
      action: "answer",
      response: "r1",
      input: "q",
      key: crypto.randomUUID(),
      answer: { kind: "approval", decision: "approve" },
    }).success,
    false,
  );
  assert.equal(urls.length, 1);
});
test("failed tasks retain usable artifacts and explain credit errors", () => {
  const snap = present({
    ...completed,
    status: "failed",
    output_text: "",
    artifacts: completed.output.filter((o) => o.type === "fal.artifact"),
    pending_inputs: [],
    final_artifacts: [],
    error: { code: "insufficient_credits", message: "" },
  });
  assert.equal(snap.media.length, 1);
  assert.match(snap.error!, /credits/);
  assert.match(errorText(402), /credits/);
  assert.match(errorText(403), /AGENT/);
  assert.match(errorText(429), /Wait/);
  assert.match(errorText(undefined, "timed out"), /running/);
});
test("invalid prompts, unsafe URL schemes and malformed answers fail validation", () => {
  for (const value of [
    { ...create, prompt: " " },
    { ...create, prompt: "x".repeat(4001) },
    { ...create, image: "file:///data" },
    { ...create, ratio: "wrong" },
    {
      action: "answer",
      key: create.key,
      response: "r",
      input: "i",
      answer: {
        kind: "answers",
        answers: [{ question_id: "q", selected_option_ids: ["a", "a"] }],
      },
    },
  ]) {
    assert.equal(commandSchema.safeParse(value).success, false);
  }
});
test("file type, size, magic bytes and request limits", async () => {
  assert.ok(fileIssue({ type: "image/svg+xml", size: 20 }));
  assert.ok(fileIssue({ type: "image/jpeg", size: 9 * 1024 * 1024 }));
  assert.ok(!matchesImage(Uint8Array.of(1, 2, 3), "image/png"));
  assert.ok(matchesImage(Uint8Array.of(255, 216, 255), "image/jpeg"));
  assert.equal(
    await readBytes(
      new Request("http://localhost", { method: "POST", body: "1234" }),
      3,
    ),
    undefined,
  );
});
test("rejects cross-origin and public usage before contacting fal", () => {
  for (const [host, origin] of [
    ["localhost:3000", "https://example.org"],
    ["example.org", "http://example.org"],
  ]) {
    assert.equal(
      guard(
        new Request("http://localhost", {
          headers: { host, origin, "x-forma": "studio" },
        }),
      )?.status,
      403,
    );
  }
});
