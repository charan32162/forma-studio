"use client";
import { perfumeTest } from "../lib/supervised";
import { useEffect, useRef, useState } from "react";
import type { Command, Create, Ratio } from "../lib/protocol";
import { textModels, promptIssue, type ImageModel } from "../lib/models";
import {
  empty,
  observe,
  received,
  storageKey,
  type Workspace,
  type Turn,
  type Chat,
} from "../lib/studio";

export function useStudio(supervised = false, recovery = false) {
  const [workspace, setWorkspace] = useState<Workspace>(empty);
  const state = useRef(empty);
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef<AbortController | null>(null);
  const [prompt, setPrompt] = useState("");
  const [ratio, setRatio] = useState<Ratio>("Auto");
  const [createModel, setCreateModel] = useState<ImageModel>(textModels[0]);
  const [notice, setNotice] = useState("");

  const textBox = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
      if (
        saved &&
        Array.isArray(saved.chats) &&
        saved.chats.every(
          (c: Chat) => typeof c.title === "string" && Array.isArray(c.turns),
        )
      ) {
        state.current = saved;
        setWorkspace(saved);
      }
    } catch {
      setStorageError("Local history could not be loaded.");
    }
    setReady(true);
    return () => running.current?.abort();
  }, []);

  const chat = workspace.chats.find((c) => c.id === workspace.active);
  const last = chat?.turns.at(-1);
  const model = createModel;
  const setModel = setCreateModel;
  const waiting = Boolean(
    last?.snapshot?.pending.length ||
    (last?.snapshot && !last.snapshot.stopped) ||
    last?.snapshot?.retryAnswer,
  );

  function save(next: Workspace) {
    state.current = next;
    setWorkspace(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setStorageError("");
    } catch {
      setStorageError(
        "History could not be saved. Keep this tab open and download your work.",
      );
    }
  }
  function reset() {
    setPrompt("");
    setNotice("");
    setRatio("Auto");
  }
  function select(id: string | null) {
    if (running.current || !ready) return;
    reset();
    save({ ...state.current, active: id });
  }
  function manage(id: string, title?: string) {
    if (running.current) return;
    const current = state.current;
    if (title) {
      save({
        ...current,
        chats: current.chats.map((c) => (c.id === id ? { ...c, title } : c)),
      });
    } else {
      if (current.active === id) reset();
      save({
        active: current.active === id ? null : current.active,
        chats: current.chats.filter((c) => c.id !== id),
      });
    }
  }
  function focus() {
    requestAnimationFrame(() => {
      textBox.current?.focus();
      textBox.current?.scrollIntoView({ block: "nearest" });
    });
  }

  // A fresh command is recorded before sending. Once accepted, retry becomes a read.
  async function run(initial: Chat, command: Command) {
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    let turn = {
      ...initial.turns.at(-1)!,
      retry:
        command.action === "confirm"
          ? { action: "resume", response: command.response }
          : command,
      ...(command.action === "confirm"
        ? { snapshot: { ...initial.turns.at(-1)!.snapshot, review: undefined } }
        : {}),
      error: undefined,
    } as Turn;
    function update(change: Partial<Turn>) {
      turn = { ...turn, ...change };
      const active = {
        ...initial,
        updated: Date.now(),
        turns: [...initial.turns.slice(0, -1), turn],
      };
      save({
        active: active.id,
        chats: [
          active,
          ...state.current.chats.filter((c) => c.id !== active.id),
        ],
      });
    }
    update({});
    try {
      await observe(command, controller.signal, (packet) => {
        if (controller.signal.aborted) return;
        if (packet.type === "snapshot") update(received(turn, packet.value));
        if (packet.type === "error") {
          const recovery: Partial<Turn> =
            command.action === "confirm"
              ? { retry: { action: "resume", response: command.response } }
              : packet.terminal
                ? { retry: undefined }
                : packet.responseId && command.action === "create"
                  ? { retry: { action: "resume", response: packet.responseId } }
                  : {};
          update({ error: packet.message, ...recovery });
        }
      });
    } catch {
      if (!controller.signal.aborted)
        update({
          error:
            "Connection interrupted. The request may still be running on fal.",
        });
    } finally {
      if (running.current === controller) {
        running.current = null;
        setBusy(false);
      }
    }
  }

  async function submit() {
    if (!ready || running.current || (!supervised && !prompt.trim()) || waiting)
      return;
    const issue = promptIssue(supervised ? perfumeTest.prompt : prompt);
    if (issue) {
      setNotice(issue);
      return;
    }
    const conversation = chat?.turns.findLast((t) => t.snapshot)?.snapshot
      ?.conversation;
    const request: Create = supervised
      ? { action: "create", key: crypto.randomUUID(), ...perfumeTest }
      : {
          action: "create",
          key: crypto.randomUUID(),
          prompt: prompt.trim(),
          model,
          ratio,
          conversation,
        };
    const base = chat ?? {
      id: crypto.randomUUID(),
      title: request.prompt.replace(/\s+/g, " ").slice(0, 58),
      updated: Date.now(),
      turns: [],
    };
    reset();
    await run(
      {
        ...base,
        turns: [...base.turns, { request }],
      },
      recovery ? { action: "recover" } : request,
    );
  }
  function answer(
    input: string,
    value: Extract<Command, { action: "answer" }>["answer"],
    label: string,
  ) {
    if (!chat || !last?.snapshot || last.snapshot.review || running.current)
      return;
    const command: Extract<Command, { action: "answer" }> = {
      action: "answer",
      key: crypto.randomUUID(),
      response: last.snapshot.id,
      input,
      answer: value,
    };
    const turn = {
      ...last,
      answer: command,
      decisions: [...(last.decisions ?? []), label],
    };
    void run({ ...chat, turns: [...chat.turns.slice(0, -1), turn] }, command);
  }
  function cancel() {
    if (!chat || !last?.snapshot || last.snapshot.phase === "cancelling")
      return;
    running.current?.abort();
    running.current = null;
    void run(chat, {
      action: "cancel",
      response: last.snapshot.id,
      key: crypto.randomUUID(),
    });
  }
  function reuse(turn: Turn) {
    setPrompt(turn.request.prompt);
    setRatio(turn.request.ratio);
    if (!turn.request.image && !turn.reference)
      setCreateModel(turn.request.model);
    setNotice("");
    focus();
  }
  return {
    recovery,
    supervised,
    workspace,
    ready,
    storageError,
    chat,
    last,
    busy,
    waiting,
    prompt,
    setPrompt,
    ratio,
    setRatio,
    model,
    setModel,
    notice,
    setNotice,
    textBox,
    select,
    manage,
    submit,
    confirm: () => {
      const v = last?.snapshot;
      if (chat && v?.review?.token && !running.current)
        void run(chat, {
          action: "confirm",
          response: v.id,
          token: v.review.token,
        });
    },
    answer,
    focus,
    cancel,
    reuse,
    retry: () => {
      if (chat && last?.retry) void run(chat, last.retry);
    },
    reconnect: () => {
      if (chat && last?.snapshot)
        void run(chat, { action: "resume", response: last.snapshot.id });
    },
  };
}
export type Studio = ReturnType<typeof useStudio>;
