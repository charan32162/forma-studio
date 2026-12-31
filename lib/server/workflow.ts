import { rememberSettings, reviewSettings } from "./review-settings.ts";
import {
  inspectCost,
  generationTarget,
  releaseCost,
  fingerprint,
  type CostHold,
} from "./cost-approval.ts";
import { matchesTest, testSize, perfumeTest } from "../supervised.ts";
import { reserve, db, digest, owns, rememberRun } from "./store.ts";
import { promptIssue } from "../models.ts";
import { client, observeResponse } from "./agent.ts";
import type { AgentClient, AgentResponseView } from "@fal-ai/client";
import {
  agentViews,
  planningAgent,
  inspectPlan,
  planSchema,
  present,
} from "./agent.ts";
import type { Command, Create, Snapshot } from "../protocol.ts";

export class WorkflowError extends Error {}

// One local Next.js process. After restart only status reads and cancellations
// are recoverable by ID. Never authorize an answer from browser history alone.
type Session = {
  request: Create;
  view: Snapshot;
  expires: number;
  answer?: string;
  sid: string;
  grant?: Grant;
};

function validateAnswer(
  session: Session | undefined,
  cmd: Extract<Command, { action: "answer" }>,
) {
  const item = session?.view.pending.find((p) => p.id === cmd.input);
  if (
    !session ||
    session.view.review ||
    item?.kind !== "clarification" ||
    item.status !== "pending" ||
    cmd.answer.kind !== "answers" ||
    (item.expires_at && !(Date.parse(item.expires_at) > Date.now())) ||
    cmd.answer.answers.length !== item.questions.length ||
    !item.questions.every((q) => {
      const a = cmd.answer.answers.find((row) => row.question_id === q.id);
      return (
        a &&
        (!a.text || q.allow_text) &&
        (q.multiple || a.selected_option_ids.length <= 1) &&
        a.selected_option_ids.every((id) =>
          q.options.some((option) => option.id === id),
        )
      );
    })
  )
    throw new WorkflowError(
      "This question cannot be verified. Start a new brief.",
    );
  const signature = JSON.stringify(cmd);
  if (session.answer && session.answer !== signature)
    throw new WorkflowError("This question has already been answered.");
  session.answer = signature;
}

const unverified =
  "Generation blocked. The pinned endpoint or single image request could not be verified.";

// Only edit a finished draft with a matching revision. Updating a draft
// never releases an approval hold.
async function review(
  agent: AgentClient,
  raw: AgentResponseView,
  request: Create,
  signal: AbortSignal,
  grants: Grant[],
  previous?: Pick<Grant, "stage" | "plan">,
  checked?: HeldTurn,
) {
  const model = request.model;
  const blocks: unknown[] = raw.output.flatMap((o) =>
    o.type === "message"
      ? o.content.filter((c) => c.type === "fal.block" && c.kind === "plan")
      : [],
  );
  const blocked = (reason: string) => ({
    model,
    pinned: false,
    reason: "Generation blocked. " + reason,
  });
  // Only an initial draft must carry its own plan. An approval response
  // refers to a separate resource, even when its output has no plan.
  if (!previous && blocks.length !== 1)
    return blocked("The draft must contain one plan.");
  if (previous) {
    if (blocks.length > 1)
      return blocked("The checkpoint contains conflicting plans.");
    const current = checked
      ? previous.plan
      : inspectPlan(
          await agent.plans.retrieve(previous.plan.id, {
            conversation: raw.fal.conversation_id,
            signal,
            timeoutMs: 12000,
          }),
          request,
        );
    if (!current || !same(current, previous.plan))
      return blocked("The approved plan changed.");
    if (blocks.length) {
      const echo = inspectPlan(blocks[0], request);
      if (!echo || !same(echo, current))
        return blocked("The checkpoint contradicts the current plan.");
    }
    blocks[0] = current;
  }
  if (
    raw.error ||
    raw.fal.pending_submission ||
    raw.output.some(
      (o) =>
        o.type === "fal.operation" &&
        o.kind === "generation" &&
        o.status === "completed",
    )
  )
    return blocked(
      "Agent reported an error, incomplete submission or existing generation.",
    );
  const parsed = planSchema.safeParse(blocks[0]);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return blocked(
      issue.path.at(-1) === "label"
        ? "The step label must contain 1 to 500 characters after trimming."
        : issue.path.at(-1) === "steps"
          ? "Expected one image step."
          : "The plan structure or image count is invalid.",
    );
  }
  let plan = parsed.data;
  const step = plan.data.steps[0];
  if (
    (step.endpoint_id !== undefined && step.endpoint_id !== model) ||
    (step.model_pinned && !step.endpoint_id)
  )
    return blocked("The step endpoint does not match the selected model.");
  if (
    !inspectPlan(plan, request) &&
    raw.status === "completed" &&
    !raw.pending_inputs.length &&
    !raw.output.some(
      (o) => o.type === "fal.operation" && o.kind === "generation",
    )
  ) {
    const updated = await agent.plans.update(
      plan.id,
      {
        conversation: raw.fal.conversation_id,
        expected_revision: plan.revision,
        steps: [
          {
            id: step.id,
            label: step.label,
            endpoint_id: model,
            model_pinned: true,
            requires_approval: true,
          },
        ],
      },
      {
        signal,
        timeoutMs: 15000,
        idempotencyKey: request.key + "-pin-" + plan.revision,
      },
    );
    const checked = inspectPlan(updated, request);
    if (
      !checked ||
      checked.id !== plan.id ||
      checked.revision <= plan.revision ||
      checked.data.steps[0].id !== step.id
    )
      return blocked(
        "The pinned update changed the plan identity or failed its revision check.",
      );
    plan = checked;
  }
  if (!inspectPlan(plan, request))
    return blocked("The endpoint must be pinned and require manual approval.");
  const pending = raw.pending_inputs[0];
  const stepInfo = plan.data.steps[0];
  const label = [stepInfo.label, stepInfo.detail].filter(Boolean).join(" · ");
  if (
    previous &&
    (previous.stage !== "start" || !pending || !same(previous.plan, plan))
  )
    return blocked(
      "The checkpoint does not match the reviewed plan and revision.",
    );
  const binding = pending
    ? await checkpoint(agent, raw, plan, Boolean(previous), signal, checked)
    : undefined;
  if (pending && !binding)
    return blocked(
      "The approval target cannot be linked to this pinned step, or the checkpoint expired. No approval was sent.",
    );
  if (request.image || request.artifact)
    return {
      model,
      pinned: true,
      reason:
        "Generation blocked. Agent cannot verify the image count for this edit.",
    };
  if (
    (matchesTest(request) &&
      [...label.matchAll(/(\d+)\s*[x\u00d7]\s*(\d+)/gi)].some(
        (m) => m[1] !== "512" || m[2] !== "512",
      )) ||
    promptIssue(label.replaceAll(model, "")) ||
    /num_images\s*[:=]\s*(?!1\b)\d+/.test(label)
  )
    return { model, pinned: true, reason: unverified };
  const grant: Grant = {
    token: crypto.randomUUID(),
    stage: pending ? "approve" : "start",
    plan,
    input: pending?.id,
    binding,
    expires: Date.now() + 600000,
    continuation: Boolean(previous),
  };
  grants.push(grant);
  return {
    model,
    pinned: true,
    reason: pending
      ? "Review the image step. This approval can spend credits."
      : "Check the plan before continuing. Generation can use credits.",
    token: grant.token,
    stage: grant.stage,
    revision: plan.revision,
  };
}

export function createWorkflow() {
  const sessions = new Map<string, Session>();
  const active = new Set<string>();
  return async function* workflow(
    cmd: Exclude<Command, { action: "recover" }>,
    signal: AbortSignal,
    sid: string,
    owner: string,
  ) {
    for (const [id, s] of sessions)
      if (s.expires < Date.now()) sessions.delete(id);
    const session =
      cmd.action === "create" ? undefined : sessions.get(cmd.response);
    if (
      session &&
      session.sid !== sid &&
      cmd.action !== "resume" &&
      cmd.action !== "cancel"
    )
      throw new WorkflowError("Review expired. Start a new brief.");
    if (cmd.action === "answer") validateAnswer(session, cmd);
    const grant = session?.grant;
    if (
      cmd.action === "confirm" &&
      (!session ||
        !grant ||
        grant.token !== cmd.token ||
        grant.expires <= Date.now())
    )
      throw new WorkflowError(
        "Review expired or already used. Start a new brief.",
      );
    if (cmd.action === "create") {
      const existing = [...sessions.values()].find(
        (s) => s.request.key === cmd.key,
      );
      if (existing) {
        if (
          existing.sid !== sid ||
          JSON.stringify(existing.request) !== JSON.stringify(cmd)
        )
          throw new WorkflowError("This request key is already in use.");
        yield existing.view;
        return;
      }
    }
    let request = cmd.action === "create" ? cmd : session?.request;
    const lock = cmd.action === "create" ? cmd.key : cmd.response;
    const execution = "paid:" + owner;
    if (cmd.action === "confirm" && active.has(execution))
      throw new WorkflowError("Another confirmation is in progress.");
    if (active.has(lock))
      throw new WorkflowError("This request is already in progress.");
    active.add(lock);
    if (cmd.action === "confirm") active.add(execution);
    try {
      const agent = planningAgent(request);
      if (
        session &&
        (cmd.action === "confirm" ||
          cmd.action === "cancel" ||
          (cmd.action === "resume" && process.env.FORMA_RECOVER_ONLY === "1"))
      ) {
        session.grant = undefined;
        session.view.review = undefined;
      }
      const views =
        cmd.action === "confirm"
          ? execute(session!, grant!, owner, signal)
          : agentViews(agent.responses, cmd, signal);
      for await (const raw of views) {
        const grants: Grant[] = [];
        const view = present(raw);
        if (request?.conversation && view.conversation !== request.conversation)
          throw new WorkflowError(
            "The Agent conversation changed. Start a new brief.",
          );
        if (cmd.action === "confirm") view.retryAnswer = false;
        if (
          cmd.action !== "create" &&
          cmd.action !== "confirm" &&
          raw.id !== cmd.response
        )
          throw new WorkflowError("Unexpected Agent response.");
        if (
          generationTarget(raw) &&
          (cmd.action === "resume" || cmd.action === "confirm")
        ) {
          const inspected = await inspectCost(agent, raw, owner, signal).catch(
            () => ({
              reason:
                "Could not verify the existing generation operation. No cost approval was sent.",
              hold: undefined,
              plan: undefined,
            }),
          );
          const hold = inspected.hold;
          const approval: Grant | undefined = hold
            ? {
                token: crypto.randomUUID(),
                stage: "cost",
                cost: hold,
                plan: hold.plan,
                input: hold.input,
                expires: Date.now() + 600000,
                continuation: true,
              }
            : undefined;
          view.stopped = true;
          view.pending = [];
          view.retryAnswer = false;
          view.error = undefined;
          view.text = "";
          view.review = {
            model: hold?.request.model ?? request?.model ?? perfumeTest.model,
            stage: "cost",
            reason: inspected.reason,
            pinned: !!inspected.plan,
            revision: inspected.plan?.revision,
            token: approval?.token,
            readOnly: !approval,
          };
          sessions.set(view.id, {
            sid,
            view,
            grant: approval,
            expires: Date.now() + 3600000,
            request: hold?.request ??
              request ?? {
                action: "create",
                key: crypto.randomUUID(),
                ...perfumeTest,
              },
          });
          yield view;
          return;
        }
        // A restarted server has lost the transient grant. Rebuild only from
        // a read of the existing run, never from browser-supplied plan fields.
        let recovered: Awaited<ReturnType<typeof recoverCheckpoint>>;
        if (
          cmd.action === "resume" &&
          (raw.pending_inputs.some((p) => p.kind === "approval") ||
            raw.fal.pending_submission)
        ) {
          const result = await recoverCheckpoint(agent, raw, owner, signal);
          if (result) {
            request = session?.request ?? result.request;
            recovered = result;
          }
        }
        // A reply to responses.answer may echo the just-answered input or
        // expose a new hold. Neither authorizes another plan or a second answer.
        const answered =
          cmd.action === "confirm" && grant?.stage === "approve"
            ? grant
            : undefined;
        if (
          (answered || recovered?.answered) &&
          (raw.pending_inputs.length || raw.fal.pending_submission)
        ) {
          const plan = answered?.plan ?? recovered!.plan;
          const sameInput = raw.pending_inputs.some(
            (p) =>
              digest(p.id) ===
              (answered?.input ? digest(answered.input) : recovered?.input),
          );
          view.pending = [];
          view.retryAnswer = false;
          view.stopped = true;
          view.review = {
            model: request!.model,
            revision: plan.revision,
            pinned: true,
            readOnly: true,
            reason: raw.fal.pending_submission
              ? "fal reports a pending submission. No retry was sent."
              : sameInput
                ? "Approval submitted. The same input is still visible. Check status without resubmitting."
                : "Approval already recorded locally. fal is waiting for another input. No further approval was sent.",
          };
          view.text = "";
          if (session) session.grant = undefined;
          yield view;
          return;
        }
        const prior = sessions.get(view.id);
        if (prior && request && prior.request.key !== request.key)
          throw new WorkflowError("The Agent response has changed.");
        const approval = raw.pending_inputs.some(
          (p) => p.kind !== "clarification",
        );
        const hasPlan = raw.output.some(
          (o) =>
            o.type === "message" &&
            o.content.some((c) => c.type === "fal.block" && c.kind === "plan"),
        );
        if (
          approval ||
          (hasPlan &&
            !view.media.length &&
            view.stopped &&
            !view.pending.length &&
            view.status === "completed")
        ) {
          view.pending = [];
          view.retryAnswer = false;
          view.stopped = true;
          if (
            request &&
            (cmd.action === "create" ||
              cmd.action === "answer" ||
              (cmd.action === "confirm" && approval) ||
              !!recovered)
          ) {
            view.review = await review(
              agent,
              raw,
              request,
              signal,
              grants,
              cmd.action === "confirm"
                ? grant
                : recovered
                  ? { stage: "start", plan: recovered.plan }
                  : undefined,
              recovered?.held,
            );
            view.error = undefined;
          } else if (cmd.action !== "confirm" || approval) {
            if (
              session?.sid === sid &&
              session.view.review &&
              cmd.action === "resume"
            )
              view.review = session.view.review;
            else if (
              cmd.action === "resume" &&
              process.env.FORMA_SUPERVISED === "1" &&
              approval
            ) {
              view.review = {
                model: perfumeTest.model,
                pinned: false,
                reason:
                  "The held turn could not be linked to the reserved plan. No approval was sent.",
              };
              view.error = undefined;
            } else view.error = unverified;
          }
        } else if (!request && view.pending.length) {
          view.pending = [];
          view.error = "This task is read-only. Start a new brief to continue.";
        }
        if (request && (!session || session.sid === sid || recovered)) {
          const keepAnswer = prior?.view.pending.some((p) =>
            view.pending.some((v) => v.id === p.id),
          );
          sessions.set(view.id, {
            sid,
            grant:
              grants[0] ??
              (cmd.action === "resume" && !recovered
                ? session?.grant
                : undefined),
            request,
            view,
            expires: Date.now() + 3600000,
            answer: keepAnswer ? prior?.answer : undefined,
          });
        }
        if (view.review) view.text = "";
        yield view;
        if (view.review) return;
      }
    } finally {
      active.delete(lock);
      if (cmd.action === "confirm") active.delete(execution);
    }
  };
}
export const workflow = createWorkflow();

type Plan = ReturnType<typeof planSchema.parse>;
type Grant = {
  token: string;
  stage: "start" | "approve" | "cost";
  cost?: CostHold;
  plan: Plan;
  input?: string;
  binding?: string;
  expires: number;
  continuation: boolean;
};
type Queue = Awaited<ReturnType<AgentClient["queue"]["retrieve"]>>;
type HeldTurn = {
  turnId: string;
  planId: string;
  executionId: string;
  stepId: string;
  order: number;
};

// Approval targets on a running plan are queued turns. The SDK queue does
// not expose a revision. Track the input target revision on the response.
async function heldTurn(
  agent: AgentClient,
  raw: AgentResponseView,
  signal: AbortSignal,
): Promise<HeldTurn | undefined> {
  const p = raw.pending_inputs[0];
  if (
    raw.pending_inputs.length !== 1 ||
    p?.kind !== "approval" ||
    !p.target?.item_id
  )
    return;
  const conversation = raw.fal.conversation_id;
  const opts = { signal, timeoutMs: 10000 };
  const state = await agent.conversations.retrieve(conversation, opts);
  if (
    state.id !== conversation ||
    state.active_response_ids.length !== 1 ||
    !state.active_response_ids.includes(raw.id)
  )
    return;
  const queue: Queue = await agent.queue.retrieve(conversation, opts);
  const matches = queue.items.filter((i) => i.turnId === p.target.item_id);
  if (matches.length !== 1 || queue.items.length !== 1) return;
  const item = matches[0],
    link = item.planStep;
  if (
    item.requiresApproval !== true ||
    !link ||
    !link.planBlockId ||
    !link.planExecutionId?.trim() ||
    !link.planStepId ||
    !Number.isSafeInteger(link.planStepOrder) ||
    queue.active_turn_ids.includes(item.turnId)
  )
    return;
  if (
    queue.items.some(
      (other) =>
        other !== item &&
        (other.planStep?.planBlockId === link.planBlockId ||
          other.planStep?.planExecutionId === link.planExecutionId),
    )
  )
    return;
  return {
    turnId: item.turnId,
    planId: link.planBlockId,
    executionId: link.planExecutionId,
    stepId: link.planStepId,
    order: link.planStepOrder,
  };
}

// Rebuild a review after restart from a locally owned, already-started
// reservation and the live queue. The draft in history may be revision 1.
async function recoverCheckpoint(
  agent: AgentClient,
  raw: AgentResponseView,
  owner: string,
  signal: AbortSignal,
) {
  const conversation = raw.fal.conversation_id;
  if (
    !owns(owner, "conversation", conversation) ||
    !owns(owner, "response", raw.id)
  )
    return;
  const locator = db()
    .prepare(
      "SELECT plan_id,input FROM run_plans WHERE owner=? AND response=? AND conversation=?",
    )
    .get(owner, digest(raw.id), digest(conversation));
  const held = await heldTurn(agent, raw, signal);
  let id =
    typeof locator?.plan_id === "string" ? locator.plan_id : held?.planId;
  let input = locator?.input;
  // Older installations only stored digests. Recover an already submitted
  // run from owned history, never authorize an answer from history alone.
  if (!id) {
    const history = await agent.conversations.items.list(conversation, {
      limit: 50,
      signal,
      timeoutMs: 12000,
    });
    const candidates = new Set(
      history.data.flatMap((i) =>
        i.response_id &&
        owns(owner, "response", i.response_id) &&
        i.type === "output" &&
        i.item.type === "message"
          ? i.item.content.flatMap((b) =>
              b.type === "fal.block" &&
              b.kind === "plan" &&
              db()
                .prepare(
                  "SELECT 1 FROM reviews WHERE owner=? AND plan=? AND stage='approve'",
                )
                .get(owner, digest(b.id))
                ? [b.id]
                : [],
            )
          : [],
      ),
    );
    if (candidates.size !== 1) return;
    id = [...candidates][0];
    const answers = history.data.flatMap((i) =>
      i.response_id === raw.id &&
      i.type === "answer" &&
      i.answer.kind === "approval" &&
      i.answer.decision === "approve"
        ? [i.input_request_id]
        : [],
    );
    if (answers.length === 1) input = digest(answers[0]);
  }
  const saved = db()
    .prepare("SELECT revision,stage FROM reviews WHERE plan=? AND owner=?")
    .get(digest(id), owner);
  if (
    !saved ||
    (!held && saved.stage !== "approve") ||
    (held && held.planId !== id)
  )
    return;
  const request = reviewSettings(owner, id);
  if (!request) return;
  const plan = inspectPlan(
    await agent.plans.retrieve(id, {
      conversation,
      signal,
      timeoutMs: 12000,
    }),
    request,
  );
  if (
    !plan ||
    plan.id !== id ||
    plan.revision !== saved.revision ||
    (held && plan.data.steps[0].id !== held.stepId)
  )
    return;
  if (held) rememberRun(owner, raw.id, conversation, id);
  return { request, plan, held, answered: saved.stage === "approve", input };
}
function same(a: Plan, b: Plan) {
  return JSON.stringify(a) === JSON.stringify(b);
}
async function checkpoint(
  agent: AgentClient,
  raw: AgentResponseView,
  plan: Plan,
  continuation: boolean,
  signal: AbortSignal,
  checked?: HeldTurn,
) {
  const p = raw.pending_inputs[0];
  if (
    raw.fal.phase !== "waiting_for_input" ||
    !["in_progress", "queued"].includes(raw.status) ||
    raw.pending_inputs.length !== 1 ||
    p.kind !== "approval" ||
    p.status !== "pending" ||
    !p.accepted_answers?.includes("approve") ||
    (p.expires_at && !(Date.parse(p.expires_at) > Date.now())) ||
    raw.error ||
    raw.fal.pending_submission ||
    raw.output.some(
      (o) => o.type === "fal.operation" && o.kind === "generation",
    )
  )
    return;
  const t = p.target,
    step = plan.data.steps[0];
  if (!t?.item_id || !Number.isSafeInteger(t.revision) || t.revision < 0)
    return;
  const identity = [
    raw.id,
    raw.fal.conversation_id,
    p.id,
    t.item_id,
    t.revision,
  ];
  if (t.item_id === plan.id)
    return t.revision === plan.revision ? JSON.stringify(identity) : undefined;
  if (!continuation) return;
  const held = checked ?? (await heldTurn(agent, raw, signal));
  if (
    !held ||
    held.turnId !== t.item_id ||
    held.planId !== plan.id ||
    held.stepId !== step.id
  )
    return;
  return JSON.stringify([...identity, held]);
}
async function* execute(
  session: Session,
  g: Grant,
  owner: string,
  signal: AbortSignal,
) {
  const { request, view } = session;
  if (g.stage === "cost") {
    if (
      !g.cost ||
      g.cost.request.model !== request.model ||
      g.cost.request.ratio !== request.ratio
    )
      throw new WorkflowError(unverified);
    try {
      yield* releaseCost(
        g.cost,
        owner,
        session.sid,
        view.id,
        view.conversation,
        signal,
      );
    } catch {
      throw new WorkflowError(
        "Cost approval could not be confirmed. Check the existing response. No automatic retry was sent.",
      );
    }
    return;
  }
  if (
    process.env.FORMA_RECOVER_ONLY === "1" &&
    (!g.continuation || !g.input || g.stage !== "approve")
  )
    throw new WorkflowError(unverified);
  if (process.env.FORMA_SUPERVISED === "1" && !matchesTest(request))
    throw new WorkflowError(unverified);
  const conversation = view.conversation;
  const opts = { signal, timeoutMs: 15000 };
  const api = planningAgent(request);
  const plan = inspectPlan(
    await api.plans.retrieve(g.plan.id, { conversation, ...opts }),
    request,
  );
  if (!plan || !same(g.plan, plan))
    throw new WorkflowError(
      "Plan changed. Start a new brief to review it again.",
    );
  {
    // A separate plan run cannot assume that the original turn's overrides persist.
    const settings = client().agent.settings.conversations;
    const old = await settings.retrieve(conversation, opts);
    if (old.version !== 1 || !Number.isInteger(old.revision))
      throw new WorkflowError(unverified);
    const model = request.model;
    const saved = g.input
      ? old
      : await settings.update(
          conversation,
          {
            expectedRevision: old.revision,
            settings: {
              ...old,
              reviewBeforeGenerating: true,
              preferredModels: {
                ...old.preferredModels,
                "text-to-image": model,
              },
              preferences: {
                ...old.preferences,
                ...(request.ratio === "Auto"
                  ? {}
                  : { aspect_ratio: request.ratio }),
              },
              groups: {
                ...old.groups,
                "text-to-image": {
                  model,
                  fields: {
                    ...(matchesTest(request) ? { image_size: testSize } : {}),
                    num_images: {
                      label: "Number of images",
                      value: 1,
                      sourceEndpointId: model,
                    },
                  },
                },
              },
            },
          },
          opts,
        );
    const group = saved.groups?.["text-to-image"];
    const size = group?.fields?.image_size;
    if (
      matchesTest(request) &&
      (!size ||
        size.sourceEndpointId !== request.model ||
        typeof size.value !== "object" ||
        Array.isArray(size.value) ||
        size.value?.width !== 512 ||
        size.value.height !== 512)
    )
      throw new WorkflowError(
        "Generation blocked. The 512 x 512 image size could not be verified.",
      );
    if (
      (saved.preferredModels?.["text-to-image"] &&
        saved.preferredModels["text-to-image"] !== model) ||
      (request.ratio !== "Auto" &&
        saved.preferences?.aspect_ratio != null &&
        saved.preferences.aspect_ratio !== request.ratio) ||
      saved.reviewBeforeGenerating !== true ||
      group?.model !== model ||
      group.fields?.num_images?.value !== 1 ||
      group.fields.num_images.sourceEndpointId !== model
    )
      throw new WorkflowError(unverified);
  }
  if (g.input) {
    const live = await api.responses.retrieve(view.id, opts);
    const blocks = live.output.flatMap((o) =>
      o.type === "message"
        ? o.content.filter((b) => b.type === "fal.block" && b.kind === "plan")
        : [],
    );
    const echoed =
      blocks.length === 1 ? inspectPlan(blocks[0], request) : undefined;
    if (
      (blocks.length > 0 && (!echoed || !same(echoed, plan))) ||
      live.id !== view.id ||
      live.fal.conversation_id !== conversation ||
      !g.binding ||
      g.binding !== (await checkpoint(api, live, plan, g.continuation, signal))
    )
      throw new WorkflowError(unverified);
  }
  signal.throwIfAborted();
  if (
    !db()
      .prepare("SELECT 1 FROM sessions WHERE id=? AND owner=? AND expires>?")
      .get(session.sid, owner, Date.now())
  )
    throw new WorkflowError("Session expired. Sign in again.");
  if (
    g.expires <= Date.now() ||
    !reserve(owner, plan.id, plan.revision, g.stage, g.continuation)
  )
    throw new WorkflowError(
      "Review expired, already used or daily plan limit reached. Check fal activity before continuing.",
    );
  rememberSettings(owner, plan.id, request);
  if (g.input)
    db()
      .prepare("INSERT OR IGNORE INTO reviewed_steps VALUES(?,?,?,?)")
      .run(owner, digest(plan.id), plan.revision, fingerprint(plan));
  if (g.input) rememberRun(owner, view.id, conversation, plan.id, g.input);
  const options = { ...opts, idempotencyKey: g.token };
  let result: AgentResponseView;
  if (g.input) {
    const body = {
      input_request_id: g.input,
      answer: { kind: "approval" as const, decision: "approve" as const },
    };
    result = await planningAgent(request, {
      path: "responses/" + encodeURIComponent(view.id) + "/input",
      body,
    }).responses.answer(view.id, body, options);
  } else {
    const body = { conversation, expected_revision: plan.revision };
    result = await planningAgent(request, {
      path: "agent/plans/" + plan.id + "/run",
      body,
    }).plans.run(plan.id, body, options);
  }
  if (
    result.fal.conversation_id !== conversation ||
    (g.input && result.id !== view.id)
  )
    throw new WorkflowError(unverified);
  if (!g.input) rememberRun(owner, result.id, conversation, plan.id);
  // Acknowledgements can still carry a pending snapshot. Refresh once by
  // response ID using GET only. Never resubmit the answer.
  if (
    g.input &&
    result.pending_inputs.length &&
    !result.fal.pending_submission
  ) {
    const current = await api.responses.retrieve(view.id, opts);
    if (current.id !== view.id || current.fal.conversation_id !== conversation)
      throw new WorkflowError(unverified);
    if (current.fal.sequence_number >= result.fal.sequence_number)
      result = current;
  }
  for await (const r of observeResponse(api.responses, result, signal)) {
    if (
      r.fal.conversation_id !== conversation ||
      r.id !== result.id ||
      (g.input && r.id !== view.id)
    )
      throw new WorkflowError(unverified);
    yield r;
  }
}
