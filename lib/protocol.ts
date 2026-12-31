import { z } from "zod";
import { imageModels, supportsTask, promptIssue } from "./models.ts";
import type { AgentInputRequest, AgentResponse } from "@fal-ai/client";

export const ratios = ["Auto", "1:1", "4:3", "3:4", "16:9", "9:16"] as const;
export type Ratio = (typeof ratios)[number];
const id = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^\s/?#\\]+$/)
  .refine((v) => v !== "." && v !== "..");
export const conversationId = id;
const key = z.string().uuid();
const selection = z
  .object({
    question_id: id,
    selected_option_ids: z
      .array(id)
      .max(20)
      .refine((ids) => ids.length === new Set(ids).size),
    text: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .refine((s) => !promptIssue(s))
      .optional(),
  })
  .strict()
  .refine((a) => Boolean(a.selected_option_ids.length || a.text));
// Approval decisions require a separate server-issued review token.
const answer = z
  .object({
    kind: z.literal("answers"),
    answers: z
      .array(selection)
      .min(1)
      .max(20)
      .refine(
        (rows) => new Set(rows.map((r) => r.question_id)).size === rows.length,
      ),
  })
  .strict();
export const imageUrl = z
  .string()
  .url()
  .max(8192)
  .refine((s) => {
    try {
      const url = new URL(s);
      return (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.port &&
        !/\.(?:mp4|mov|webm|mkv|avi|m4v|mp3|wav|gif|svg|pdf)$/i.test(
          decodeURIComponent(url.pathname),
        )
      );
    } catch {
      return false;
    }
  });
export const commandSchema = z
  .discriminatedUnion("action", [
    z
      .object({
        action: z.literal("create"),
        key,
        model: z.enum(imageModels),
        prompt: z.string().trim().min(1).max(4000),
        conversation: id.optional(),
        image: imageUrl.optional(),
        artifact: id.optional(),
        ratio: z.enum(ratios),
      })
      .strict(),
    z
      .object({
        action: z.literal("answer"),
        key,
        response: id,
        input: id,
        answer,
      })
      .strict(),
    z
      .object({ action: z.literal("confirm"), response: id, token: key })
      .strict(),
    z.object({ action: z.literal("recover") }).strict(),
    z.object({ action: z.literal("resume"), response: id }).strict(),
    z.object({ action: z.literal("cancel"), key, response: id }).strict(),
  ])
  .superRefine((cmd, ctx) => {
    if (cmd.action !== "create") return;
    const issue = promptIssue(cmd.prompt);
    if (issue) ctx.addIssue({ code: "custom", message: issue });
    if (
      (cmd.image && cmd.artifact) ||
      (cmd.artifact && !cmd.conversation) ||
      !supportsTask(cmd.model, Boolean(cmd.image || cmd.artifact))
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Choose an approved model for one image or one reference.",
      });
    }
  });
export type Command = z.infer<typeof commandSchema>;
export type Create = Extract<Command, { action: "create" }>;
export type Media = { id: string; url: string; mime: string };
export type Snapshot = {
  id: string;
  conversation: string;
  text: string;
  phase: AgentResponse["fal"]["phase"];
  status: AgentResponse["status"];
  media: Media[];
  pending: AgentInputRequest[];
  stopped: boolean;
  error?: string;
  retryAnswer?: boolean;
  review?: {
    model: Create["model"];
    pinned: boolean;
    readOnly?: boolean;
    reason: string;
    token?: string;
    stage?: "start" | "approve" | "cost";
    label?: string;
    revision?: number;
  };
  activity?: string;
};
export type Packet =
  | { type: "snapshot"; value: Snapshot }
  | { type: "error"; message: string; responseId?: string; terminal?: boolean }
  | { type: "done" };

export const uploadLimit = 8 * 1024 * 1024;
export function fileIssue(file: Pick<File, "size" | "type">) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type))
    return "Choose a PNG, JPEG or WebP image.";
  if (!file.size || file.size > uploadLimit)
    return "Choose a non-empty image up to 8 MB.";
}

export function matchesImage(bytes: Uint8Array, type: string) {
  const starts = (signature: number[], offset = 0) =>
    signature.every((byte, i) => bytes[i + offset] === byte);
  return (
    (type === "image/png" && starts([137, 80, 78, 71, 13, 10, 26, 10])) ||
    (type === "image/jpeg" && starts([255, 216, 255])) ||
    (type === "image/webp" &&
      starts([82, 73, 70, 70]) &&
      starts([87, 69, 66, 80], 8))
  );
}

export function assistantMessage(
  view: Pick<
    Snapshot,
    "status" | "media" | "pending" | "error" | "text" | "review" | "retryAnswer"
  >,
) {
  if (view.review) return "";
  if (
    view.status === "completed" &&
    !view.error &&
    !view.retryAnswer &&
    !view.pending.length &&
    view.media.some(
      (m) =>
        /^image\/(jpeg|png|webp)$/i.test(m.mime) &&
        imageUrl.safeParse(m.url).success,
    )
  )
    return "Your image is ready.";
  return view.text;
}
