"use client";
import { perfumeTest, testEstimate } from "../lib/supervised";
import { useEffect, useRef, useState } from "react";
import {
  LogOut,
  ArrowUpRight,
  CircleHelp,
  PanelLeft,
  Menu,
  Shuffle,
  Plus,
  Images,
  ArrowRight,
} from "lucide-react";
import { storageKey } from "../lib/studio";
import { Dialog } from "./dialog";
import { Sidebar } from "./sidebar";
import { Composer } from "./composer";
import { Cost } from "./cost";
import { Thread } from "./thread";
import { useStudio, type Studio } from "./use-studio";

const ideas = [
  [
    "Product photography",
    "Create one premium studio photograph of an amber glass perfume bottle on black volcanic rock. Use a burnt orange backdrop, angled sunlight and crisp reflections.",
  ],
  [
    "Cinematic scene",
    "Create a cinematic still of a traveller in a red jacket facing a glowing circular portal on an Icelandic beach. Reflect the portal in the wet sand under misty blue mountains.",
  ],
  [
    "Social media ad",
    "Create a premium summer ad for a mango juice brand. Show a cold yellow can surrounded by fresh mangoes and a splash of juice. Leave space for a headline.",
  ],
  [
    "Brand campaign",
    "Create a bold sportswear campaign image. Float a white running shoe with black laces above a vivid lime background, with a soft shadow and a dynamic diagonal angle.",
  ],
  [
    "Interior design",
    "Render a warm minimalist living room with a curved cream sofa, an olive tree, a low walnut table and afternoon sunlight falling through an arch.",
  ],
  [
    "Creative portrait",
    "Create an editorial profile portrait of an adult woman with slicked-back hair and silver hoop earrings, using electric blue rim light against a lilac backdrop.",
  ],
];

function Welcome({ s }: { s: Studio }) {
  const [offset, setOffset] = useState(0);
  return (
    <div className="welcome wrap">
      <h1>
        What will you <em>create?</em>
      </h1>
      <p className="intro">
        Describe one image, choose a model and review the plan.
      </p>
      <Composer s={s} />
      <div className="section-label flex items-center justify-between">
        <h2 className="flex items-center gap-2">
          <Images size={16} />
          Prompt ideas
        </h2>
        <button
          className="subtle"
          disabled={s.busy}
          onClick={() =>
            setOffset(
              (offset + 1 + Math.floor(Math.random() * (ideas.length - 1))) %
                ideas.length,
            )
          }
        >
          <Shuffle size={14} />
          Shuffle
        </button>
      </div>
      <div className="ideas grid grid-cols-3 gap-3">
        {ideas.map((_, i) => {
          const idx = (i + offset) % ideas.length;
          const [title, prompt] = ideas[idx];
          return (
            <button
              key={title}
              className="idea"
              data-idx={idx}
              disabled={s.busy}
              onClick={() => {
                s.setPrompt(prompt);
                s.focus();
              }}
            >
              <span
                className="art"
                style={{
                  backgroundPosition:
                    (idx % 3) * 50 + "% " + Math.floor(idx / 3) * 100 + "%",
                }}
              />
              <span className="caption">
                {title}
                <ArrowUpRight size={16} />
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Guide({
  configured,
  close,
}: {
  configured: boolean;
  close: () => void;
}) {
  return (
    <Dialog title="Studio guide" onClose={close}>
      <div className="guide">
        {!configured && (
          <div className="setup-guide">
            <h3>Connect fal</h3>
            <p>
              Create a key with the <b>AGENT</b> preset in the{" "}
              <a
                href="https://fal.ai/dashboard/keys"
                rel="noreferrer"
                target="_blank"
              >
                fal dashboard <ArrowUpRight size={13} />
              </a>
              . Set <code>FAL_KEY</code> in <code>.env.local</code> on the
              server and restart it. Keep the key out of the prompt.
            </p>
          </div>
        )}
        <h3>Start with a subject</h3>
        <p>
          Pick a prompt idea to edit it, or describe one image. Add the mood,
          lighting and framing. Press Enter to send and Shift + Enter for a new
          line.
        </p>
        <h3>Manual review</h3>
        <p>
          Sending a brief uses fal Agent and may cost credits. Check the model
          and format before starting. Approve the image step and the generation
          charge separately when requested.
        </p>
        <h3>Keep your result</h3>
        <p>
          Expand the image to inspect details. Reuse the brief to describe
          another image in the conversation.
        </p>
        <h3>Privacy</h3>
        <p>
          Briefs go to fal. History stays in this browser. Download files before
          links expire.
        </p>
      </div>
    </Dialog>
  );
}

export default function Workspace({
  configured,
  supervised,
  recovery,
}: {
  configured: boolean;
  supervised: boolean;
  recovery: boolean;
}) {
  const s = useStudio(supervised, recovery);
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [guide, setGuide] = useState(false);
  const drawer = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (mobile) drawer.current?.showModal();
    else drawer.current?.close();
  }, [mobile]);
  const sidebar = (
    <Sidebar
      s={s}
      close={() => setMobile(false)}
      configured={configured}
      guide={() => {
        setMobile(false);
        setGuide(true);
      }}
    />
  );
  return (
    <div className="shell flex h-dvh">
      {!collapsed && <aside className="side hidden md:flex">{sidebar}</aside>}
      <dialog
        className="drawer"
        ref={drawer}
        aria-label="Conversations"
        onCancel={() => setMobile(false)}
        onClick={(e) => {
          if (e.target === drawer.current) setMobile(false);
        }}
      >
        <div className="side flex">{mobile && sidebar}</div>
      </dialog>
      <main className="min-w-0 flex-1 flex flex-col">
        <header className="topbar flex items-center gap-3">
          <button
            className="icon hidden md:flex"
            aria-label="Toggle sidebar"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed(!collapsed)}
          >
            <PanelLeft size={18} />
          </button>
          <button
            className="icon md:hidden"
            aria-label="Open sidebar"
            onClick={() => setMobile(true)}
          >
            <Menu size={20} />
          </button>
          <span className="crumb hidden md:block">Studio</span>
          <span className="slash hidden md:block">/</span>
          <strong className="truncate">
            {s.chat?.title ?? "New creation"}
          </strong>
          <div className="ml-auto flex items-center gap-4 shrink-0">
            <span
              className="review-mode"
              title="Generation requires your confirmation."
            >
              Manual review
            </span>
            {s.last?.snapshot?.conversation && (
              <Cost conversation={s.last.snapshot.conversation} />
            )}
            <button
              className="subtle"
              aria-label="Studio guide"
              onClick={() => setGuide(true)}
            >
              <CircleHelp size={17} />
              <span className="hidden sm:block">Quick guide</span>
            </button>
            <button
              className="icon"
              title="Sign out"
              aria-label="Sign out"
              onClick={async () => {
                try {
                  const res = await fetch("/api/auth/logout", {
                    method: "POST",
                    headers: { "x-forma": "studio" },
                  });
                  if (res.ok) {
                    localStorage.removeItem(storageKey);
                    location.replace("/");
                    return;
                  }
                } catch {}
                alert("Could not sign out. Try again.");
              }}
            >
              <LogOut size={17} />
            </button>
          </div>
          {s.chat && (
            <button
              className="icon md:hidden"
              aria-label="Start new"
              disabled={s.busy}
              onClick={() => s.select(null)}
            >
              <Plus size={19} />
            </button>
          )}
        </header>
        {s.storageError && (
          <p className="notice" role="alert">
            {s.storageError}
          </p>
        )}
        <div className="scroll-area" key={s.chat?.id ?? "home"}>
          {s.chat ? (
            <Thread s={s} />
          ) : supervised ? (
            <div className="welcome wrap">
              <h1>
                Review the <em>test brief</em>
              </h1>
              <p className="intro">{perfumeTest.model}</p>
              <div className="question text-left">
                <p>{perfumeTest.prompt}</p>
                <p>{testEstimate}</p>
                <p>
                  {recovery
                    ? "Look up the pending response without starting another plan. You will review it before approving."
                    : "Preparing a plan contacts fal. Generation requires a separate confirmation."}
                </p>
                <button
                  className="enter"
                  disabled={!s.ready || s.busy}
                  onClick={() => void s.submit()}
                >
                  {recovery ? "Check existing approval" : "Prepare fal plan"}
                </button>
              </div>
            </div>
          ) : (
            <Welcome s={s} />
          )}
        </div>
        {s.chat && !supervised && (
          <div className="dock wrap">
            <Composer s={s} />
            <small>
              One image per plan. Review before generating.{" "}
              <button onClick={() => setGuide(true)}>
                How it works <ArrowRight size={12} />
              </button>
            </small>
          </div>
        )}
      </main>
      {guide && <Guide configured={configured} close={() => setGuide(false)} />}
    </div>
  );
}
