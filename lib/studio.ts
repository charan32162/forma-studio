import type { Command, Create, Media, Packet, Snapshot } from "./protocol.ts";

export type Turn = {
  request: Create;
  snapshot?: Snapshot;
  retry?: Command;
  error?: string;
  reference?: Media;
  decisions?: string[];
  answer?: Extract<Command, { action: "answer" }>;
};
export type Chat = {
  id: string;
  title: string;
  updated: number;
  turns: Turn[];
};
export type Workspace = { chats: Chat[]; active: string | null };
export const empty: Workspace = { chats: [], active: null };
// Old conversations may contain unrestricted approval commands. Keep that
// storage intact, but never replay it into the image-only workflow.
export const storageKey = "forma.workspace.images.v1";

export function groupByDate(chats: Chat[], filter: string) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const groups: Record<string, Chat[]> = {
    Today: [],
    Yesterday: [],
    Earlier: [],
  };
  const query = filter.trim().toLowerCase();
  for (const chat of chats) {
    // Sidebar titles are shortened. A product name can occur later in a brief.
    if (
      !chat.title.toLowerCase().includes(query) &&
      !chat.turns.some((turn) =>
        turn?.request?.prompt?.toLowerCase().includes(query),
      )
    )
      continue;
    groups[
      chat.updated >= +today
        ? "Today"
        : chat.updated >= +yesterday
          ? "Yesterday"
          : "Earlier"
    ].push(chat);
  }
  return Object.entries(groups).filter(([, items]) => items.length);
}

export function received(turn: Turn, view: Snapshot): Turn {
  const retry: Command | undefined = view.retryAnswer
    ? turn.answer
    : !view.stopped
      ? { action: "resume", response: view.id }
      : undefined;
  return { ...turn, snapshot: view, error: undefined, retry };
}

const headers = { "x-forma": "studio" };
export async function upload(file: File) {
  const res = await fetch("/api/upload", {
    method: "POST",
    body: file,
    headers,
    signal: AbortSignal.timeout(50000),
  });
  const body = await res.json();
  if (res.status === 401) location.replace("/");
  if (!res.ok) throw new Error(body.message);
  return body.url as string;
}

export async function observe(
  command: Command,
  signal: AbortSignal,
  onPacket: (p: Packet) => void,
) {
  const res = await fetch("/api/agent", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal: AbortSignal.any([signal, AbortSignal.timeout(285000)]),
  });
  if (res.status === 401) location.replace("/");
  if (!res.ok) {
    const error = await res.json().catch(() => null);
    onPacket({
      type: "error",
      message: error?.message || "Unable to start the request. Try again.",
    });
    return;
  }
  if (!res.body) throw new Error("No response body");
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error("Stream interrupted");
      const lines = (buffer + value).split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const packet: Packet = JSON.parse(line);
        onPacket(packet);
        if (packet.type === "done" || packet.type === "error") return;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
