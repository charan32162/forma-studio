import type {
  AgentClient,
  AgentResponseView,
  AgentInputRequest,
  AgentOperation,
} from "@fal-ai/client";
import { planSchema, planningAgent, observeResponse } from "./agent.ts";
import { db, digest, owns, claimCost, allowance } from "./store.ts";
import { promptIssue } from "../models.ts";
import { reviewSettings } from "./review-settings.ts";
import type { Create } from "../protocol.ts";
import { matchesTest, perfumeTest } from "../supervised.ts";
import { setTimeout as pause } from "node:timers/promises";

type Approval = Extract<AgentInputRequest, { kind: "approval" }>;
type Plan = ReturnType<typeof planSchema.parse>;
export type CostHold = {
  plan: Plan;
  request: Create;
  operation: string;
  input: string;
  binding: string;
};
type Inspection = { reason: string; hold?: CostHold; plan?: Plan };
const blocked = (reason: string, plan?: Plan): Inspection => ({ reason, plan });
const invalid =
  "The pending operation could not be linked to the approved plan. No cost approval was sent.";
export function generationTarget(r: AgentResponseView) {
  const input = r.pending_inputs[0];
  if (input?.kind !== "approval") return;
  return r.output.find(
    (o): o is AgentOperation =>
      o.type === "fal.operation" &&
      o.kind === "generation" &&
      o.id === input.target.item_id,
  );
}
function pending(p: AgentInputRequest, op: AgentOperation): p is Approval {
  return (
    p?.kind === "approval" &&
    p.status === "pending" &&
    p.target.item_id === op.id &&
    Number.isSafeInteger(p.target.revision) &&
    p.target.revision >= 0 &&
    (op.revision == null || op.revision === p.target.revision) &&
    p.accepted_answers.includes("approve") &&
    (!p.expires_at || Date.parse(p.expires_at) > Date.now())
  );
}
export function fingerprint(plan: Plan) {
  const s = plan.data.steps[0];
  return digest(
    JSON.stringify([
      plan.id,
      s.id,
      s.label.trim(),
      s.detail ?? "",
      s.endpoint_id,
      s.model_pinned,
    ]),
  );
}

// Legacy supervised reviews remain local. Normal reviewer runs additionally
// require persisted settings, a step fingerprint and a bound approval input.
function reviewEnabled() {
  if (!allowance()) return false;
  if (
    process.env.FORMA_SUPERVISED !== "1" &&
    process.env.FORMA_RECOVER_ONLY !== "1"
  )
    return true;
  return (
    process.env.FORMA_LOCAL_COST_REVIEW === "visible-single" &&
    process.env.FORMA_SUPERVISED === "1" &&
    process.env.FORMA_RECOVER_ONLY === "1" &&
    !process.env.FORMA_ORIGIN
  );
}
function conflicts(request: Create) {
  const exact = matchesTest(request);
  return function contradictory(value: unknown): boolean {
    if (!value || typeof value !== "object") return false;
    if (Array.isArray(value)) return value.some(contradictory);
    return Object.entries(value).some(([key, v]) => {
      if (
        [
          "num_images",
          "numImages",
          "batch_size",
          "num_outputs",
          "image_count",
          "group_size",
        ].includes(key)
      )
        return v !== 1;
      if (["endpoint_id", "endpointId", "model"].includes(key))
        return v !== request.model;
      if (
        key === "image_size" &&
        request.ratio !== "Auto" &&
        v &&
        typeof v === "object" &&
        "width" in v &&
        "height" in v
      ) {
        const [w, h] = request.ratio.split(":").map(Number);
        if (
          typeof v.width !== "number" ||
          typeof v.height !== "number" ||
          v.width <= 0 ||
          v.height <= 0 ||
          v.width * h !== v.height * w
        )
          return true;
      }
      if (exact && (key === "width" || key === "height")) return v !== 512;
      if (key === "aspect_ratio" && request.ratio !== "Auto")
        return v !== request.ratio;
      if (exact && key === "image_size" && typeof v === "string")
        return !/^512\s*[x\u00d7]\s*512$/i.test(v);
      return contradictory(v);
    });
  };
}
export async function inspectCost(
  api: AgentClient,
  r: AgentResponseView,
  owner: string,
  signal: AbortSignal,
): Promise<Inspection> {
  const op = generationTarget(r),
    p = r.pending_inputs[0],
    conversation = r.fal.conversation_id;
  const opts = { signal, timeoutMs: 12000 };
  const locator = db()
    .prepare(
      "SELECT plan_id,input FROM run_plans WHERE owner=? AND response=? AND conversation=?",
    )
    .get(owner, digest(r.id), digest(conversation));
  const legacy =
    process.env.FORMA_SUPERVISED === "1" && !process.env.FORMA_ORIGIN;
  const request: Create | undefined =
    typeof locator?.plan_id === "string"
      ? reviewSettings(owner, locator.plan_id)
      : legacy
        ? { action: "create", key: crypto.randomUUID(), ...perfumeTest }
        : undefined;
  if (!request || (!legacy && !locator?.input)) return blocked(invalid);
  const exact = matchesTest(request);
  const contradictory = conflicts(request);
  if (
    !op ||
    r.fal.phase !== "waiting_for_input" ||
    !["in_progress", "queued"].includes(r.status) ||
    r.fal.pending_input_ids.length !== 1 ||
    r.fal.pending_input_ids[0] !== p?.id ||
    r.output.filter(
      (o) => o.type === "fal.input_request" && o.status === "pending",
    ).length !== 1 ||
    r.pending_inputs.length !== 1 ||
    !pending(p, op) ||
    r.fal.pending_submission ||
    r.error ||
    op.name !== request.model ||
    !op.id ||
    !p.id ||
    contradictory(op) ||
    contradictory(p) ||
    r.artifacts.length > 0 ||
    op.status !== "queued" ||
    op.error ||
    r.output.filter((o) => o.type === "fal.operation").length !== 1 ||
    !owns(owner, "response", r.id) ||
    !owns(owner, "conversation", conversation)
  )
    return blocked(invalid);
  const state = await api.conversations.retrieve(conversation, opts);
  if (
    state.id !== conversation ||
    state.active_response_ids.length !== 1 ||
    state.active_response_ids[0] !== r.id
  )
    return blocked(invalid);
  const run = await api.runs.retrieve(op.id, conversation, opts);
  const target = run.input_requests[0];
  if (
    contradictory(run) ||
    run.operation.name !== request.model ||
    run.operation.id !== op.id ||
    run.operation.kind !== "generation" ||
    run.operation.status !== "queued" ||
    run.operation.error ||
    run.input_requests.length !== 1 ||
    !pending(target, run.operation) ||
    target.id !== p.id ||
    target.target.revision !== p.target.revision ||
    target.prompt !== p.prompt ||
    run.artifacts.some((a) => a.media_type === "image")
  )
    return blocked(invalid);
  const history = await api.conversations.items.list(conversation, {
    ...opts,
    limit: 50,
  });
  if (
    history.next_cursor ||
    history.data.some(
      (i) =>
        i.type === "output" &&
        i.item.type === "fal.operation" &&
        !(
          i.response_id !== r.id &&
          i.item.status === "completed" &&
          i.response_id &&
          owns(owner, "response", i.response_id) &&
          db()
            .prepare("SELECT 1 FROM cost_answers WHERE operation=?")
            .get(digest(i.item.id))
        ) &&
        (i.response_id !== r.id ||
          i.item.id !== op.id ||
          i.item.name !== op.name ||
          i.item.kind !== "generation" ||
          i.item.status !== "queued"),
    )
  )
    return blocked(invalid);
  const prior = history.data.flatMap((i) =>
    i.response_id === r.id &&
    i.type === "answer" &&
    i.answer.kind === "approval" &&
    i.answer.decision === "approve"
      ? [i.input_request_id]
      : [],
  );
  if (prior.length !== 1 || prior[0] === p.id) return blocked(invalid);

  if (locator && locator.input !== digest(prior[0])) return blocked(invalid);
  // Older builds retained only the digest of the approved plan ID. Resolve it
  // from the owned original planning response, never from a browser field.
  const drafts = history.data.flatMap((i) =>
    i.response_id &&
    i.response_id !== r.id &&
    owns(owner, "response", i.response_id) &&
    i.type === "output" &&
    i.item.type === "message"
      ? i.item.content.flatMap((b) =>
          b.type === "fal.block" && b.kind === "plan" ? [b] : [],
        )
      : [],
  );
  const id =
    typeof locator?.plan_id === "string"
      ? locator.plan_id
      : drafts.length === 1
        ? drafts[0].id
        : undefined;
  if (!id) return blocked(invalid);
  const saved = db()
    .prepare(
      "SELECT revision FROM reviews WHERE owner=? AND plan=? AND stage='approve'",
    )
    .get(owner, digest(id));
  if (!saved) return blocked(invalid);
  const currentPlan = await api.plans.retrieve(id, { ...opts, conversation });
  if (contradictory(currentPlan.data)) return blocked(invalid);
  const parsed = planSchema.safeParse(currentPlan);
  if (!parsed.success) return blocked(invalid);
  const plan = parsed.data,
    step = plan.data.steps[0];
  if (
    promptIssue(
      [step.label, step.detail]
        .filter(Boolean)
        .join(" ")
        .replaceAll(request.model, ""),
    ) ||
    plan.id !== id ||
    plan.revision !== Number(saved.revision) + 1 ||
    step.requires_approval !== false ||
    step.model_pinned !== true ||
    step.endpoint_id !== request.model
  )
    return blocked(invalid);
  const proof = db()
    .prepare(
      "SELECT fingerprint FROM reviewed_steps WHERE owner=? AND plan=? AND revision=?",
    )
    .get(owner, digest(id), saved.revision);
  if (proof) {
    if (proof.fingerprint !== fingerprint(plan)) return blocked(invalid);
  } else {
    if (!legacy) return blocked(invalid);
    const draft = planSchema.safeParse(drafts[0]);
    if (
      drafts.length !== 1 ||
      !draft.success ||
      draft.data.id !== id ||
      draft.data.revision !== Number(saved.revision) - 1
    )
      return blocked(invalid);
    const before = draft.data.data.steps[0];
    if (
      before.id !== step.id ||
      before.label !== step.label ||
      (step.detail && step.detail !== before.detail) ||
      (before.endpoint_id && before.endpoint_id !== step.endpoint_id)
    )
      return blocked(invalid);
  }
  if (
    db()
      .prepare(
        "SELECT 1 FROM cost_answers WHERE plan=? OR operation=? OR input=?",
      )
      .get(digest(id), digest(op.id), digest(p.id))
  )
    return blocked(
      "A cost approval was already attempted. Check status only.",
      plan,
    );
  const settings = await api.settings.conversations.retrieve(
    conversation,
    opts,
  );
  const group = settings.groups?.["text-to-image"],
    fields = group?.fields,
    size = fields?.image_size;
  if (
    settings.version !== 1 ||
    !Number.isSafeInteger(settings.revision) ||
    settings.reviewBeforeGenerating !== true ||
    (settings.preferredModels?.["text-to-image"] != null &&
      settings.preferredModels["text-to-image"] !== step.endpoint_id) ||
    (request.ratio !== "Auto" &&
      settings.preferences?.aspect_ratio != null &&
      settings.preferences.aspect_ratio !== request.ratio) ||
    Object.entries(fields ?? {}).some(([name, f]) =>
      contradictory({ [name]: f.value }),
    ) ||
    group?.model !== step.endpoint_id ||
    fields?.num_images?.value !== 1 ||
    fields.num_images.sourceEndpointId !== step.endpoint_id ||
    (size && size.sourceEndpointId !== step.endpoint_id) ||
    (exact &&
      (size?.sourceEndpointId !== step.endpoint_id ||
        !size.value ||
        typeof size.value !== "object" ||
        Array.isArray(size.value) ||
        size.value.width !== 512 ||
        size.value.height !== 512))
  )
    return blocked("The one-image settings could not be verified.", plan);
  // One pending input alone is not evidence of group cardinality.
  const toolOutputs =
    r.fal.activities?.flatMap((a) =>
      a.kind === "tool" &&
      a.output &&
      typeof a.output === "object" &&
      !Array.isArray(a.output) &&
      "runId" in a.output
        ? [a.output]
        : [],
    ) ?? [];
  const visible =
    toolOutputs.length === 1 &&
    toolOutputs[0].runId === op.id &&
    toolOutputs[0].attempt === 1 &&
    toolOutputs[0].requestId === null &&
    run.artifacts.length === 0 &&
    op.artifact_ids.length === 0 &&
    run.operation.artifact_ids.length === 0;
  if (!visible)
    return blocked(
      "The operation is not the only visible unsubmitted generation. No cost approval was sent.",
      plan,
    );
  const tools = (r.fal.activities ?? []).filter((a) => a.kind === "tool");
  if (
    tools.length !== 1 ||
    tools.some((t) => contradictory(t.arguments) || contradictory(t.output))
  )
    return blocked(invalid, plan);
  if (!reviewEnabled())
    return blocked(
      "fal has not exposed a verifiable one-image approval group with the exact model and size. No cost approval was sent.",
      plan,
    );
  const queue = await api.queue.retrieve(conversation, opts);
  if (
    queue.items.length ||
    queue.active_turn_ids.some((turn) => turn !== tools[0].turn_id)
  )
    return blocked(
      "Additional queued or active work is visible. No cost approval was sent.",
      plan,
    );
  const evidence = [
    op.name,
    op.revision ?? null,
    settings.revision,
    group.model,
    fields.num_images.value,
    size?.value,
    request.ratio,
    settings.preferences?.aspect_ratio,
    p.prompt,
    p.expires_at,
    tools[0].turn_id,
    tools[0].arguments,
  ];
  return {
    plan,
    reason: "One generation is ready. Confirm only if you accept the charges.",
    hold: {
      request,
      plan,
      operation: op.id,
      input: p.id,
      binding: digest(
        JSON.stringify([
          owner,
          conversation,
          r.id,
          prior[0],
          plan,
          op.id,
          p.id,
          p.target.revision,
          evidence,
        ]),
      ),
    },
  };
}

export async function* releaseCost(
  hold: CostHold,
  owner: string,
  session: string,
  response: string,
  conversation: string,
  signal: AbortSignal,
) {
  if (!reviewEnabled()) throw Error("Manual review required");
  const api = planningAgent(),
    opts = { signal, timeoutMs: 15000 };
  const live = await api.responses.retrieve(response, opts);
  if (live.id !== response || live.fal.conversation_id !== conversation)
    throw Error("Changed response");
  const verified = await inspectCost(api, live, owner, signal);
  signal.throwIfAborted();
  if (
    verified.hold?.binding !== hold.binding ||
    !db()
      .prepare("SELECT 1 FROM sessions WHERE id=? AND owner=? AND expires>?")
      .get(session, owner, Date.now()) ||
    !claimCost(
      owner,
      hold.plan.id,
      hold.plan.revision - 1,
      hold.operation,
      hold.input,
    )
  )
    throw Error("Changed or consumed cost approval");
  const body = { input_request_id: hold.input, decision: "approve" as const };
  const scoped = planningAgent(undefined, {
    path: "agent/runs/" + encodeURIComponent(hold.operation) + "/answer",
    body,
    conversation,
  });
  const result = await scoped.runs.answer(
    hold.operation,
    conversation,
    body,
    opts,
  );
  if (
    (result.submittedCount !== undefined && result.submittedCount !== 1) ||
    result.failedCount ||
    result.cancelledCount
  )
    throw Error("Unexpected run counts");
  let current = await api.responses.retrieve(response, opts);
  for (
    let i = 0;
    i < 5 && current.pending_inputs.some((p) => p.id === hold.input);
    i++
  ) {
    await pause(1000, undefined, { signal });
    current = await api.responses.retrieve(response, opts);
  }
  for await (const snapshot of observeResponse(
    api.responses,
    current,
    signal,
  )) {
    if (
      snapshot.id !== response ||
      snapshot.fal.conversation_id !== conversation
    )
      throw Error("Changed response");
    yield snapshot;
  }
}
