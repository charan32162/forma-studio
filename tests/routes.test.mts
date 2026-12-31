import {
  rememberSettings,
  reviewSettings,
} from "../lib/server/review-settings.ts";
import { readOnlyAgent } from "../scripts/diagnose-fal.mts";
import { digest, reserve, claimCost } from "../lib/server/store.ts";
import { promptIssue } from "../lib/models.ts";
import { perfumeTest, testSize } from "../lib/supervised.ts";
import { buildRequest } from "../lib/server/agent.ts";
import { issueCookie, ownerId } from "../lib/server/auth.ts";
import { remember, db } from "../lib/server/store.ts";
let cookie = "";
import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { POST as agent } from "../app/api/agent/route.ts";
import { POST as upload } from "../app/api/upload/route.ts";
import { POST as cost } from "../app/api/cost/route.ts";
import type { AgentResponse } from "@fal-ai/client";
import type { Packet } from "../lib/protocol.ts";
import { editModels, textModels } from "../lib/models.ts";
import { planningAgent } from "../lib/server/agent.ts";
import { commandSchema } from "../lib/protocol.ts";

const origin = "http://127.0.0.1:3000";
const request = (body: BodyInit, type = "application/json") =>
  new Request(origin, {
    method: "POST",
    body,
    headers: {
      cookie,
      origin,
      host: "127.0.0.1:3000",
      "x-forma": "studio",
      "content-type": type,
    },
  });
const create = {
  action: "create",
  model: "fal-ai/flux/schnell",
  prompt: "One ad",
  ratio: "Auto",
  key: crypto.randomUUID(),
};
const view: AgentResponse = {
  id: "r",
  status: "completed",
  error: null,
  usage: null,
  fal: {
    phase: "finished",
    sequence_number: 3,
    conversation_id: "c",
    pending_input_ids: [],
    final_artifact_ids: [],
  },
  output: [
    {
      type: "fal.artifact",
      kind: "media",
      id: "picture",
      media_type: "image",
      revision: 1,
      files: [
        {
          url: "https://example.org/still.png",
          mime_type: "image/png",
          role: "main",
        },
      ],
    },
  ],
};
const original = globalThis.fetch;
const sendCommand = async (cmd: unknown) => {
  const response = await agent(request(JSON.stringify(cmd)));
  const body = await response.text();
  assert.doesNotMatch(body, /isolated-test-credential/);
  return {
    status: response.status,
    packets: body
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  };
};
const previous = process.env.FAL_KEY;

test("the same simultaneous submission makes one SDK request and only its verified clarification is answered", async () => {
  let calls = 0;
  let release!: () => void;
  const pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  globalThis.fetch = async (url, init) => {
    calls++;
    if (calls === 1) {
      await pause;
      return Response.json({
        ...view,
        status: "in_progress",
        fal: {
          ...view.fal,
          phase: "waiting_for_input",
          pending_input_ids: ["first"],
        },
        output: [
          {
            type: "fal.input_request",
            kind: "clarification",
            id: "first",
            status: "pending",
            prompt: "Lighting?",
            questions: [
              {
                id: "lighting",
                text: "Lighting?",
                multiple: false,
                allow_text: false,
                options: [{ id: "sun", label: "Sun" }],
              },
            ],
          },
        ],
      });
    }
    assert.match(String(url), /\/input$/);
    assert.equal(JSON.parse(String(init?.body)).answer.kind, "answers");
    return Response.json({
      ...view,
      output: [
        {
          type: "message",
          id: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "Sunlight", annotations: [] }],
        },
      ],
    });
  };
  const first = sendCommand(create);
  await new Promise((resolve) => setImmediate(resolve));
  const second = await sendCommand(create);
  release();
  assert.equal(second.packets[0].terminal, true);
  assert.equal((await first).packets[0].value.pending[0].kind, "clarification");
  const answer = (choice: string) =>
    sendCommand({
      action: "answer",
      key: crypto.randomUUID(),
      response: view.id,
      input: "first",
      answer: {
        kind: "answers",
        answers: [{ question_id: "lighting", selected_option_ids: [choice] }],
      },
    });
  assert.equal((await answer("unlisted")).packets[0].terminal, true);
  assert.equal((await answer("sun")).packets[0].value.text, "Sunlight");
  assert.equal((await answer("sun")).packets[0].terminal, true);
  assert.equal(calls, 2);
});
beforeEach(() => {
  Object.assign(process.env, {
    NODE_ENV: "test",
    FORMA_ORIGIN: "",
    FORMA_DATA_DIR: ":memory:",
    FORMA_DAILY_LIMIT: "1",
    FORMA_REVIEWER_LOGIN: "test",
    FORMA_REVIEWER_HASH: "a".repeat(32) + ":" + "b".repeat(128),
  });
  db().exec("DELETE FROM hits;DELETE FROM reviews;");
  create.key = crypto.randomUUID();
  view.id = crypto.randomUUID();
  process.env.FAL_KEY = "isolated-test-credential";
  cookie = issueCookie().split(";")[0];
  remember(ownerId(), "conversation", "c");
  remember(ownerId(), "response", "r");
  remember(ownerId(), "image", "https://example.org/one.png");
  globalThis.fetch = async () => {
    throw Error("Unexpected external request");
  };
});
afterEach(() => {
  globalThis.fetch = original;
  if (previous === undefined) delete process.env.FAL_KEY;
  else process.env.FAL_KEY = previous;
});

test("no SDK request for a spoofed model, count, media type, raw approval or queue command", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw Error("denied");
  };
  for (const cmd of [
    { ...create, model: "fal-ai/flux/schnell/extra" },
    { ...create, model: "other/model" },
    { ...create, model: editModels[0] },
    { ...create, model: null },
    { ...create, model: textModels[0], image: "https://example.org/ref.png" },
    {
      ...create,
      model: editModels[0],
      image: "https://example.org/clip.mp4?size=small",
    },
    { ...create, prompt: "Create two images" },
    { ...create, prompt: "make a video" },
    { ...create, num_images: 2 },
    { ...create, fal: { reviewBeforeGenerating: false } },
    {
      action: "answer",
      key: create.key,
      input: "a",
      response: "r",
      answer: { kind: "approval", decision: "approve" },
    },
    { action: "render", response: "r", review: create.key },
  ])
    assert.equal((await sendCommand(cmd)).status, 400);
  const forged = await sendCommand({
    action: "answer",
    key: create.key,
    input: "unknown",
    response: "r",
    answer: {
      kind: "answers",
      answers: [{ question_id: "q", selected_option_ids: ["approve"] }],
    },
  });
  assert.equal(forged.packets[0].terminal, true);
  assert.equal(calls, 0);
});

test("even internal calls cannot run plans, release holds, approve or submit without review", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw Error("denied");
  };
  const cmd = commandSchema.parse(create);
  assert.ok(cmd.action === "create");
  const api = planningAgent(cmd);
  await assert.rejects(api.responses.create({ input: "test" }));
  await assert.rejects(
    api.responses.answer("r", {
      input_request_id: "q",
      answer: { kind: "approval", decision: "approve" },
    }),
  );
  await assert.rejects(
    api.plans.run("p", { conversation: "c", expected_revision: 1 }),
  );
  await assert.rejects(
    api.queue.setApproval("c", "q", { requiresApproval: false }),
  );
  await assert.rejects(api.runs.retry("r", "c"));
  assert.equal(calls, 0);
});

test("all six endpoints can be pinned for review only, once, without invoking a model", async () => {
  for (const model of [...textModels, ...editModels]) {
    const calls: string[] = [];
    const edit = model.endsWith("/edit");
    const cmd = {
      ...create,
      key: crypto.randomUUID(),
      model,
      ...(edit ? { image: "https://example.org/one.png" } : {}),
    };
    const plan = {
      type: "fal.block",
      kind: "plan",
      id: "draft",
      revision: 2,
      fallback_text: "One draft",
      data: { steps: [{ id: "s", label: "Still life" }] },
    };
    const id = crypto.randomUUID();
    globalThis.fetch = async (url, init) => {
      calls.push(init?.method + " " + new URL(String(url)).pathname);
      const body = JSON.parse(String(init?.body));
      if (init?.method === "PATCH") {
        assert.equal(body.expected_revision, 2);
        assert.deepEqual(body.steps, [
          {
            ...plan.data.steps[0],
            endpoint_id: model,
            requires_approval: true,
            model_pinned: true,
          },
        ]);
        return Response.json({
          ...plan,
          revision: 3,
          data: { steps: body.steps },
        });
      }
      assert.equal(init?.redirect, "error");
      const controls = body.fal.generation_settings_overrides;
      assert.equal(controls.reviewBeforeGenerating, true);
      assert.equal(body.model, undefined);
      if (!edit) {
        const group = controls.groups["text-to-image"];
        assert.equal(group.model, model);
        assert.equal(group.fields.num_images.value, 1);
        assert.equal(group.fields.num_images.sourceEndpointId, model);
      } else assert.equal(controls.groups, undefined);
      return Response.json({
        ...view,
        id,
        output: [
          {
            type: "message",
            role: "assistant",
            status: "completed",
            id: "m",
            content: [plan],
          },
        ],
      });
    };
    const first = await sendCommand(cmd);
    assert.equal(first.packets[0].value?.review?.pinned, true);
    assert.equal(!!first.packets[0].value.review.token, !edit);
    assert.deepEqual(await sendCommand(cmd), first);
    assert.deepEqual(calls, [
      "POST /api/agent-v2/sdk/responses",
      "PATCH /api/agent-v2/sdk/agent/plans/draft",
    ]);
  }
});

test("opaque approvals, mismatched models and multiple steps never get approval or automatic substitution", async () => {
  const step = {
    id: "s",
    label: "one",
    endpoint_id: create.model,
    model_pinned: true,
    requires_approval: true,
  };
  for (const steps of [
    [],
    [step, step],
    [{ ...step, endpoint_id: "other/model" }],
    [{ ...step, endpoint_id: textModels[1] }],
    [step],
  ]) {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return Response.json({
        ...view,
        id: crypto.randomUUID(),
        status: "in_progress",
        fal: {
          ...view.fal,
          phase: "waiting_for_input",
          pending_input_ids: ["a"],
        },
        output: [
          {
            type: "message",
            role: "assistant",
            status: "completed",
            id: "m",
            content: [
              {
                type: "fal.block",
                kind: "plan",
                id: "p",
                revision: 1,
                fallback_text: "one",
                data: { steps },
              },
            ],
          },
          {
            type: "fal.input_request",
            id: "a",
            kind: "approval",
            status: "pending",
            prompt: "Approve?",
            target: { item_id: "p", revision: 1 },
            accepted_answers: ["approve", "reject"],
          },
        ],
      });
    };
    const first = await sendCommand({ ...create, key: crypto.randomUUID() });
    const snapshot = first.packets[0].value;
    assert.deepEqual(snapshot.pending, []);
    assert.equal(
      !!snapshot.review.token,
      steps.length === 1 && steps[0] === step,
    );
    assert.equal(
      snapshot.review.pinned,
      steps.length === 1 && steps[0] === step,
    );
    assert.equal(calls, 1);
  }
});

test("a transient SDK failure is not automatically resubmitted", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ error: { message: "retry" } }, { status: 503 });
  };
  const result = await sendCommand(create);
  assert.equal(result.packets[0].type, "error");
  assert.equal(calls, 1);
});

test("POST returns displayable media without exposing SDK credentials or private activities", async () => {
  let auth = "";
  globalThis.fetch = async (_, init) => {
    auth = new Headers(init?.headers).get("Authorization") ?? "";
    return Response.json({
      ...view,
      fal: {
        ...view.fal,
        activities: [{ kind: "reasoning", content: "private-activity" }],
      },
    });
  };
  const response = await agent(request(JSON.stringify(create)));
  const text = await response.text();
  assert.equal(auth, "Key isolated-test-credential");
  assert.doesNotMatch(text, /isolated-test-credential|private-activity/);
  const packets: Packet[] = text
    .trim()
    .split("\n")
    .map((row) => JSON.parse(row));
  assert.equal(packets[0].type, "snapshot");
  assert.equal(packets[0].value.media[0].mime, "image/png");
  assert.equal(packets[1].type, "done");
});
test("an actual SDK HTTP failure is mapped to a safe billing message", async () => {
  globalThis.fetch = async () =>
    Response.json(
      { error: { message: "Private upstream message" } },
      { status: 402 },
    );
  const response = await agent(request(JSON.stringify(create)));
  const body = await response.text();
  assert.match(body, /Insufficient fal credits/);
  assert.doesNotMatch(body, /Private upstream/);
});
test("local 403 and upstream 403 are distinguishable without exposing credentials", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json(
      { error: { code: "forbidden", message: "isolated-test-credential" } },
      { status: 403 },
    );
  };
  const crossOrigin = request(JSON.stringify(create));
  crossOrigin.headers.set("origin", "https://example.org");
  const blocked = await agent(crossOrigin);
  assert.equal(blocked.status, 403);
  assert.match(await blocked.text(), /locally/);
  assert.equal(calls, 0);
  const upstream = await agent(request(JSON.stringify(create)));
  const packet = await upstream.text();
  assert.equal(calls, 1);
  assert.match(packet, /403.*AGENT/);
  assert.doesNotMatch(packet, /isolated-test-credential/);
});
test("a cancelled job is observed without a second create", async () => {
  const urls: string[] = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return Response.json({ ...view, id: "r", status: "cancelled", output: [] });
  };
  const result = await agent(
    request(
      JSON.stringify({
        action: "cancel",
        response: "r",
        key: crypto.randomUUID(),
      }),
    ),
  );
  assert.match(await result.text(), /cancelled/);
  assert.equal(urls.length, 1);
  assert.match(urls[0], /responses\/r\/cancel$/);
});
test("generation summary preserves unpriced requests and converts nano-USD", async () => {
  globalThis.fetch = async () =>
    Response.json({
      totalCostNanoUsd: 125000000,
      pricedRequestCount: 1,
      unpricedRequestCount: 2,
    });
  const res = await cost(request("c"));
  assert.deepEqual(await res.json(), { usd: 0.125, priced: 1, unpriced: 2 });
});
test("invalid JSON, empty prompts and disguised images fail before a provider request", async () => {
  assert.equal((await agent(request("{"))).status, 400);
  assert.equal(
    (await agent(request(JSON.stringify({ ...create, prompt: " " })))).status,
    400,
  );
  assert.equal((await upload(request("<svg/>", "image/png"))).status, 400);
});
test("image uploads go through fal storage and return only the public reference", async () => {
  const methods: string[] = [];
  globalThis.fetch = async (_, init) => {
    methods.push(init?.method ?? "GET");
    return init?.method === "PUT"
      ? new Response(null, { status: 200 })
      : Response.json({
          file_url: "https://example.org/reference.png",
          upload_url: "https://example.org/private",
        });
  };
  const res = await upload(
    request(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
      "image/png",
    ),
  );
  assert.deepEqual(await res.json(), {
    url: "https://example.org/reference.png",
  });
  assert.deepEqual(methods, ["POST", "PUT"]);
});

function mockPlan(mode = "ok") {
  const plan = {
    type: "fal.block",
    kind: "plan",
    id: crypto.randomUUID(),
    revision: 3,
    fallback_text: "One draft",
    data: {
      steps: [
        {
          id: "s",
          label: "Still life",
          model_pinned: true,
          requires_approval: true,
          endpoint_id: create.model,
        },
      ],
    },
  };
  const draft = {
    ...view,
    output: [
      {
        type: "message",
        role: "assistant",
        status: "completed",
        id: "m",
        content: [plan],
      },
    ],
  };
  const run = {
    ...view,
    id: crypto.randomUUID(),
    status: "in_progress",
    fal: { ...view.fal, phase: "waiting_for_input", pending_input_ids: ["a"] },
    output: [
      {
        type: "fal.input_request",
        id: "a",
        kind: "approval",
        status: "pending",
        prompt: "Approve?",
        target: { item_id: plan.id, revision: 3 },
        accepted_answers: ["approve", "reject"],
      },
    ],
  };
  if (["step", "swapped", "turn", "foreign", "wrongRevision"].includes(mode)) {
    run.output[0].target.item_id = mode === "step" ? "s" : "held-turn";
    if (mode === "wrongRevision")
      run.output[0].target = { item_id: plan.id, revision: 2 };
  }
  if (mode === "long") plan.data.steps[0].label = "x".repeat(501);
  if (mode === "step")
    plan.data.steps[0].label = "No batch. No retry. Make one image.";
  const calls: string[] = [];
  let settings = {
    version: 1,
    revision: 1,
    groups: {},
    reviewBeforeGenerating: false,
  };
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname.split("/sdk/")[1];
    calls.push(path);
    const body = init?.body && JSON.parse(String(init.body));
    if (path === "responses") return Response.json(draft);
    if (path.includes("settings/")) {
      if (mode === "size" && body)
        delete body.settings.groups["text-to-image"].fields.image_size;
      if (body) settings = body.settings;
      return Response.json(
        mode === "count" ? { ...settings, groups: {} } : settings,
      );
    }
    if (path === "agent/plans/" + plan.id)
      return Response.json(
        mode === "changed" ? { ...plan, revision: 4 } : plan,
      );
    if (path.endsWith("/run")) {
      assert.deepEqual(body, { conversation: "c", expected_revision: 3 });
      if (mode === "failure")
        return Response.json({ error: { message: "lost" } }, { status: 503 });
      return Response.json(run);
    }
    if (path === "conversations/c")
      return Response.json({ id: "c", active_response_ids: [run.id] });
    if (path === "agent/queues/c")
      return Response.json({
        active_turn_ids: [],
        items: [
          {
            turnId: "held-turn",
            requiresApproval: true,
            planStep: {
              planBlockId: mode === "foreign" ? "wrong" : plan.id,
              planStepId: "s",
              planExecutionId: "exec",
              planStepOrder: 1,
            },
          },
        ],
      });
    if (path === "responses/" + run.id) {
      if (mode === "swapped") run.output[0].target.item_id = plan.id;
      return Response.json(run);
    }
    if (path === "responses/" + run.id + "/input") {
      assert.deepEqual(body, {
        input_request_id: "a",
        answer: { kind: "approval", decision: "approve" },
      });
      return Response.json({ ...view, id: run.id });
    }
    throw Error("Unexpected call");
  };
  return calls;
}
function confirmation(p: Awaited<ReturnType<typeof sendCommand>>) {
  const v = p.packets[0].value;
  assert.ok(v?.review?.token, p.packets[0].message);
  return { action: "confirm", response: v.id, token: v.review.token };
}
test("one manual start, separate manual checkpoint, no replay or second plan", async () => {
  const calls = mockPlan();
  const start = confirmation(await sendCommand(create));
  assert.deepEqual(calls, ["responses"]);
  assert.ok(
    (await sendCommand({ ...start, token: crypto.randomUUID() })).packets[0]
      .terminal,
  );
  const [first, again] = await Promise.all([
    sendCommand(start),
    sendCommand(start),
  ]);
  const approve = confirmation(first);
  assert.ok(again.packets[0].terminal);
  assert.equal(calls.filter((c) => c.endsWith("/run")).length, 1);
  assert.equal(calls.filter((c) => c.endsWith("/input")).length, 0);
  const done = await sendCommand(approve);
  assert.equal(done.packets[0].value?.media.length, 1, done.packets[0].message);
  assert.ok((await sendCommand(approve)).packets[0].terminal);
  assert.equal(calls.filter((c) => c.endsWith("/input")).length, 1);
  view.id = crypto.randomUUID();
  const next = mockPlan();
  const extra = confirmation(
    await sendCommand({ ...create, key: crypto.randomUUID() }),
  );
  assert.match((await sendCommand(extra)).packets[0].message, /daily plan/);
  assert.equal(
    next.some((c) => c.endsWith("/run")),
    false,
  );
});
for (const mode of ["changed", "count", "failure"])
  test("manual execution fails closed on " + mode, async () => {
    const calls = mockPlan(mode);
    const cmd = confirmation(await sendCommand(create));
    assert.ok((await sendCommand(cmd)).packets[0].terminal);
    assert.ok((await sendCommand(cmd)).packets[0].terminal);
    assert.equal(
      calls.filter((c) => c.endsWith("/run")).length,
      mode === "failure" ? 1 : 0,
    );
  });

test("a new login cannot reuse another session's review or read foreign resources", async () => {
  const calls = mockPlan();
  const start = confirmation(await sendCommand(create));
  cookie = issueCookie().split(";")[0];
  assert.ok((await sendCommand(start)).packets[0].terminal);
  assert.equal(
    (await sendCommand({ action: "resume", response: "foreign" })).status,
    403,
  );
  assert.equal((await cost(request("foreign"))).status, 403);
  assert.deepEqual(calls, ["responses"]);
});
test("a zero allowance blocks the execution endpoint", async () => {
  process.env.FORMA_DAILY_LIMIT = "0";
  const calls = mockPlan();
  const start = confirmation(await sendCommand(create));
  assert.ok((await sendCommand(start)).packets[0].terminal);
  assert.equal(
    calls.some((c) => c.endsWith("/run")),
    false,
  );
});

test("supervised mode only prepares one 512 square Schnell image and blocks lost size controls", async () => {
  process.env.FORMA_SUPERVISED = "1";
  try {
    const cmd = { ...create, ...perfumeTest, action: "create" as const };
    const fields =
      buildRequest(cmd).fal?.generation_settings_overrides?.groups?.[
        "text-to-image"
      ]?.fields;
    assert.deepEqual(fields?.image_size, testSize);
    assert.equal(fields?.num_images?.value, 1);
    const calls = mockPlan("size");
    for (const change of [
      { model: textModels[1] },
      { ratio: "Auto" },
      { prompt: "other" },
    ])
      assert.equal((await sendCommand({ ...cmd, ...change })).status, 403);
    const start = confirmation(await sendCommand(cmd));
    assert.deepEqual(calls, ["responses"]);
    const result = await sendCommand(start);
    assert.match(result.packets[0].message, /512/);
    assert.ok(!calls.some((path) => path.endsWith("/run")));
  } finally {
    delete process.env.FORMA_SUPERVISED;
  }
});

for (const mode of ["step", "turn", "foreign", "wrongRevision", "swapped"])
  test("approval binding - " + mode, async () => {
    const calls = mockPlan(mode);
    const first = confirmation(await sendCommand(create));
    const result = await sendCommand(first);
    const next = result.packets[0].value;
    assert.notEqual(next.id, first.response);
    assert.equal(calls.filter((c) => c.endsWith("/input")).length, 0);
    if (mode === "foreign" || mode === "wrongRevision" || mode === "step") {
      assert.equal(next.review.token, undefined);
      assert.match(next.review.reason, /approval target/);
      return;
    }
    const cmd = confirmation(result);
    const done = await sendCommand(cmd);
    if (mode === "swapped") {
      assert.ok(done.packets[0].terminal);
      assert.equal(
        calls.some((c) => c.endsWith("/input")),
        false,
      );
      return;
    }
    assert.ok(done.packets[0].value.media.length);
    assert.ok(calls.includes("responses/" + next.id + "/input"));
    assert.equal(calls.filter((c) => c.endsWith("/run")).length, 1);
  });
test("overlong label fails before any run, no batch or no retry does not trigger the prompt filter", async () => {
  const calls = mockPlan("long");
  const review = (await sendCommand(create)).packets[0].value.review;
  assert.equal(review.token, undefined);
  assert.match(review.reason, /500/);
  assert.deepEqual(calls, ["responses"]);
  assert.equal(
    promptIssue("Create one still life. No batch, no retry."),
    undefined,
  );
});
test("diagnostics enforce read-only SDK requests and reject writes before transport", async () => {
  const methods: string[] = [];
  const a = readOnlyAgent("dummy", async (_, init) => {
    methods.push(init!.method!);
    return Response.json({ data: [], next_cursor: null });
  });
  await a.conversations.list();
  await assert.rejects(
    a.plans.run("x", { conversation: "c", expected_revision: 2 }),
  );
  await assert.rejects(a.responses.cancel("r"));
  await assert.rejects(
    a.responses.answer("r", {
      input_request_id: "i",
      answer: { kind: "approval", decision: "approve" },
    }),
  );
  assert.deepEqual(methods, ["GET"]);
});
for (const change of [
  "none",
  "turn",
  "execution",
  "revision",
  "plan",
  "step",
  "model",
  "hold",
  "response",
  "ambiguous",
  "input",
  "settings",
  "count",
  "duplicate",
  "expired",
  "inactive",
  "approvalFlag",
  "pin",
  "multiStep",
  "wrongPlan",
  "newPlanRevision",
  "size",
]) {
  test(
    "supervised restart: revision 2 with no run plan block and queued target - " +
      change,
    async () => {
      process.env.FORMA_SUPERVISED = "1";
      try {
        process.env.FORMA_RECOVER_ONLY = "1";
        const old = crypto.randomUUID(),
          run = crypto.randomUUID(),
          id = crypto.randomUUID();
        const owner = ownerId();
        remember(owner, "response", run);
        remember(owner, "response", old);
        assert.ok(reserve(owner, id, 2, "start", false));
        const step = {
          id: "step",
          label: "x".repeat(500),
          endpoint_id: perfumeTest.model,
          model_pinned: true,
          requires_approval: true,
        };
        const plan = {
          type: "fal.block",
          kind: "plan",
          id,
          revision: 2,
          fallback_text: "test",
          data: { steps: [step] },
        };
        const input = {
          type: "fal.input_request",
          id: "i",
          kind: "approval",
          status: "pending",
          target: { item_id: "turn", revision: 1 },
          accepted_answers: ["approve", "reject"],
        };
        const held = {
          turnId: "turn",
          requiresApproval: true,
          position: 1,
          kind: "continuation",
          planStep: {
            planBlockId: id,
            planStepId: "step",
            planExecutionId: "exec",
            planStepOrder: 1,
          },
        };
        const paths: string[] = [];
        let reviewing = true;
        globalThis.fetch = async (url, init) => {
          const path = new URL(String(url)).pathname.split("/sdk/")[1];
          paths.push(init?.method + " " + path);
          if (path === "conversations")
            return Response.json({
              data: [
                { id: "foreign", active_response_ids: ["other"] },
                { id: "c", active_response_ids: [run] },
              ],
              next_cursor: null,
            });
          const corrupt = (field: string) => !reviewing && change === field;
          if (path === "responses/" + run) {
            const pending = {
              ...input,
              id: corrupt("input") ? "other" : "i",
              target: {
                ...input.target,
                revision: corrupt("revision") ? 2 : 1,
              },
              expires_at: corrupt("expired")
                ? "2000-01-01T00:00:00Z"
                : undefined,
            };
            return Response.json({
              ...view,
              id: corrupt("response") ? old : run,
              status: "in_progress",
              fal: {
                ...view.fal,
                phase: "waiting_for_input",
                pending_input_ids: [pending.id],
              },
              output: [pending],
            });
          }
          if (path === "conversations/c")
            return Response.json({
              id: "c",
              active_response_ids: corrupt("inactive") ? [] : [run],
            });
          if (path === "agent/queues/c") {
            const item = {
              ...held,
              turnId: corrupt("turn") ? "else" : "turn",
              requiresApproval: !corrupt("hold"),
              planStep: {
                ...held.planStep,
                planBlockId: corrupt("plan") ? "other" : id,
                planExecutionId: corrupt("execution") ? "other" : "exec",
                planStepId: corrupt("step") ? "wrong" : "step",
              },
            };
            return Response.json({
              active_turn_ids: [],
              items: corrupt("ambiguous") ? [item, item] : [item],
            });
          }
          if (path === "agent/plans/" + id)
            return Response.json({
              ...plan,
              id: corrupt("wrongPlan") ? "other" : id,
              revision: corrupt("newPlanRevision") ? 3 : 2,
              data: {
                steps: corrupt("multiStep")
                  ? [step, step]
                  : [
                      {
                        ...step,
                        endpoint_id: corrupt("model")
                          ? textModels[1]
                          : step.endpoint_id,
                        model_pinned: !corrupt("pin"),
                        requires_approval: !corrupt("approvalFlag"),
                      },
                    ],
              },
            });
          if (path === "agent/settings/conversations/c")
            return Response.json({
              version: 1,
              revision: 9,
              reviewBeforeGenerating: !corrupt("settings"),
              groups: {
                "text-to-image": {
                  model: step.endpoint_id,
                  fields: {
                    image_size: corrupt("size") ? undefined : testSize,
                    num_images: {
                      value: corrupt("count") ? 2 : 1,
                      sourceEndpointId: step.endpoint_id,
                    },
                  },
                },
              },
            });
          if (path === "responses/" + run + "/input") {
            assert.equal(init?.method, "POST");
            assert.deepEqual(JSON.parse(String(init?.body)), {
              input_request_id: "i",
              answer: { kind: "approval", decision: "approve" },
            });
            return Response.json({ ...view, id: run });
          }
          throw Error("Unexpected write");
        };
        assert.equal(
          (await sendCommand({ ...create, ...perfumeTest })).status,
          403,
        );
        const next = await sendCommand(
          change === "none"
            ? { action: "recover" }
            : { action: "resume", response: run },
        );
        assert.equal(
          next.packets[0].value?.review?.stage,
          "approve",
          next.packets[0].message,
        );
        const approve = confirmation(next);
        assert.equal(approve.response, run);
        assert.deepEqual(paths, [
          ...(change === "none" ? ["GET conversations"] : []),
          "GET responses/" + run,
          "GET conversations/c",
          "GET agent/queues/c",
          "GET agent/plans/" + id,
        ]);
        const stage = () =>
          db().prepare("SELECT stage FROM reviews WHERE plan=?").get(digest(id))
            ?.stage;
        assert.equal(stage(), "start");
        reviewing = false;
        const result = await sendCommand(approve);
        const ok = change === "none" || change === "duplicate";
        if (ok)
          assert.equal(
            result.packets[0].value?.media?.length,
            1,
            result.packets[0].message,
          );
        else assert.ok(result.packets[0].terminal);
        if (change === "duplicate")
          assert.ok((await sendCommand(approve)).packets[0].terminal);
        assert.deepEqual(
          paths.filter((p) => !p.startsWith("GET ")),
          ok ? ["POST responses/" + run + "/input"] : [],
        );
        assert.equal(stage(), ok ? "approve" : "start");
      } finally {
        delete process.env.FORMA_RECOVER_ONLY;
        delete process.env.FORMA_SUPERVISED;
      }
    },
  );
}

test("legacy reservation with revision 1 draft and revision 3 plan: operation correlation and controls", async () => {
  process.env.FORMA_SUPERVISED = "1";
  process.env.FORMA_RECOVER_ONLY = "1";
  try {
    const owner = ownerId(),
      id = crypto.randomUUID(),
      run = crypto.randomUUID(),
      draft = crypto.randomUUID();
    remember(owner, "response", run);
    remember(owner, "response", draft);
    assert.ok(reserve(owner, id, 2, "start", false));
    assert.ok(reserve(owner, id, 2, "approve", true));
    const step = {
      id: "step",
      label: "One 512 x 512 image. No batch. No retry.",
      model_pinned: true,
      requires_approval: false,
      endpoint_id: perfumeTest.model,
    };
    const plan = {
      id,
      type: "fal.block",
      kind: "plan",
      revision: 3,
      data: { steps: [step] },
    };
    const input = {
      type: "fal.input_request",
      id: "cost",
      kind: "approval",
      target: { item_id: "op", revision: 1 },
      accepted_answers: ["approve", "reject"],
      status: "pending",
      prompt: "Review",
    };
    const op = {
      type: "fal.operation",
      kind: "generation",
      status: "queued",
      name: perfumeTest.model,
      id: "op",
      artifact_ids: [],
      error: null,
    };
    for (const change of [
      "visible",
      "default",
      "additional",
      "otherTool",
      "extraQueue",
      "conflict",
      "secondActive",
      "otherHistory",
      "lostMode",
      "changedAfterReview",
      "extraInput",
      "foreign",
      "size",
      "count",
      "input",
      "model",
      "label",
      "revision",
      "approval",
      "batch",
      "prior",
      "attempt",
      "replaced",
      "operationRevision",
      "artifacts",
      "old",
      "unpin",
    ]) {
      process.env.FORMA_LOCAL_COST_REVIEW =
        change === "default" ? "" : "visible-single";
      let changedAfterReview = false;
      const writes: string[] = [];
      globalThis.fetch = async (url, init) => {
        const path = new URL(String(url)).pathname.split("/sdk/")[1];
        if (init?.method !== "GET") {
          writes.push(path);
          throw Error();
        }
        if (path === "responses/" + run)
          return Response.json({
            ...view,
            id: run,
            status: "in_progress",
            output: [
              op,
              input,
              ...(change === "additional"
                ? [{ ...op, id: "other" }]
                : change === "extraInput"
                  ? [{ ...input, id: "other" }]
                  : []),
            ],
            fal: {
              ...view.fal,
              phase: "waiting_for_input",
              pending_input_ids: ["cost"],
              activities: [
                ...(change === "otherTool"
                  ? [{ kind: "tool", output: { runId: "other" } }]
                  : []),
                {
                  kind: "tool",
                  arguments: change === "conflict" ? { num_images: 2 } : {},
                  output: {
                    runId: "op",
                    attempt: change === "attempt" ? 2 : 1,
                    requestId: null,
                  },
                },
              ],
            },
          });
        if (path === "agent/queues/c")
          return Response.json({
            items: change === "extraQueue" ? [{}] : [],
            active_turn_ids: [],
          });
        if (path === "conversations/c")
          return Response.json({
            id: "c",
            active_response_ids:
              change === "secondActive" ? [run, "other"] : [run],
          });
        if (path === "agent/runs/op")
          return Response.json({
            operation: {
              ...op,
              id: change === "foreign" ? "different" : "op",
              revision: change === "operationRevision" ? 2 : null,
              name: change === "model" ? textModels[1] : op.name,
            },
            artifacts: change === "artifacts" ? [{ media_type: "image" }] : [],
            input_requests:
              change === "batch"
                ? [input, input]
                : [{ ...input, id: change === "input" ? "other" : "cost" }],
          });
        if (path === "conversations/c/items")
          return Response.json({
            next_cursor: null,
            data: [
              ...(change === "otherHistory"
                ? [
                    {
                      type: "output",
                      response_id: run,
                      item: { ...op, id: "extra" },
                    },
                  ]
                : []),
              {
                type: "output",
                response_id: draft,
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
                response_id: run,
                input_request_id: change === "prior" ? "cost" : "first",
                answer: { kind: "approval", decision: "approve" },
              },
            ],
          });
        if (path === "agent/plans/" + id)
          return Response.json({
            ...plan,
            revision: change === "revision" ? 4 : change === "old" ? 2 : 3,
            data: {
              steps: [
                {
                  ...step,
                  id: change === "replaced" ? "new" : step.id,
                  label: change === "label" ? "changed" : step.label,
                  model_pinned: change !== "unpin",
                  requires_approval: change === "approval",
                },
              ],
            },
          });
        if (path === "agent/settings/conversations/c")
          return Response.json({
            version: 1,
            revision: 7,
            reviewBeforeGenerating: true,
            groups: {
              "text-to-image": {
                model: op.name,
                fields: {
                  image_size: change === "size" ? undefined : testSize,
                  num_images: {
                    value: change === "count" || changedAfterReview ? 2 : 1,
                    sourceEndpointId: op.name,
                  },
                },
              },
            },
          });
        throw Error("Unexpected path");
      };
      const next = await sendCommand({ action: "resume", response: run });
      const review = next.packets[0].value?.review;
      assert.equal(review?.stage, "cost", change);
      if (["visible", "lostMode", "changedAfterReview"].includes(change)) {
        assert.equal(review.revision, 3);
        assert.ok(review.token);
        if (change !== "visible") {
          if (change === "lostMode") delete process.env.FORMA_LOCAL_COST_REVIEW;
          else changedAfterReview = true;
          assert.ok(
            (await sendCommand(confirmation(next))).packets[0].terminal,
          );
        }
      } else assert.equal(review.token, undefined, change);
      assert.deepEqual(writes, []);
    }
  } finally {
    delete process.env.FORMA_LOCAL_COST_REVIEW;
    delete process.env.FORMA_RECOVER_ONLY;
    delete process.env.FORMA_SUPERVISED;
  }
});

test("an operation cost claim cannot be repeated, transferred or used before the first approval", () => {
  const owner = ownerId(),
    id = crypto.randomUUID(),
    op = crypto.randomUUID(),
    input = crypto.randomUUID();
  assert.ok(reserve(owner, id, 2, "start", false));
  assert.equal(claimCost(owner, id, 2, op, input), false);
  assert.ok(reserve(owner, id, 2, "approve", true));
  assert.equal(claimCost("other", id, 2, op, input), false);
  assert.equal(claimCost(owner, id, 3, op, input), false);
  process.env.FORMA_DAILY_LIMIT = "0";
  assert.equal(claimCost(owner, id, 2, op, input), false);
  process.env.FORMA_DAILY_LIMIT = "1";
  assert.ok(claimCost(owner, id, 2, op, input));
  assert.equal(claimCost(owner, id, 2, op, input), false);
  assert.equal(claimCost(owner, id, 2, "replacement", "replacement"), false);
  assert.equal(
    db().prepare("SELECT stage FROM reviews WHERE plan=?").get(digest(id))
      ?.stage,
    "approve",
  );
});

test("normal reviewer settings bind each text endpoint and ratio without retaining the brief", () => {
  const owner = ownerId();
  for (const model of textModels) {
    const id = crypto.randomUUID();
    const request = {
      ...create,
      action: "create" as const,
      ratio: "3:4" as const,
      model,
    };
    rememberSettings(owner, id, request);
    const saved = reviewSettings(owner, id);
    assert.equal(saved?.model, model);
    assert.equal(saved?.ratio, "3:4");
    assert.equal(saved?.prompt, "");
    assert.equal(reviewSettings("other", id), undefined);
    assert.throws(() =>
      rememberSettings(owner, id, { ...request, ratio: "1:1" }),
    );
  }
});
