import { assistantMessage } from "../lib/protocol";
import { matchesTest, testEstimate, costWarning } from "../lib/supervised";
import { useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  Expand,
  LoaderCircle,
  PencilLine,
  RotateCcw,
  TriangleAlert,
} from "lucide-react";
import type { Studio } from "./use-studio";
import type { Media, Snapshot } from "../lib/protocol";
import { Dialog, Mark } from "./dialog";
import { Inputs } from "./inputs";
import { modelLabels } from "../lib/models";

function Result({ media, current }: { media: Media; current: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  async function download() {
    setSaving(true);
    try {
      const response = await fetch(media.url, {
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(60000),
      });
      if (!response.ok) throw Error();
      const url = URL.createObjectURL(await response.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = "forma-" + Date.now() + "." + media.mime.split("/")[1];
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  const picture = (
    <img
      alt="Generated image"
      referrerPolicy="no-referrer"
      src={media.url}
      onLoad={(event) => {
        // A delayed image can push its controls below the fixed prompt box.
        if (!current || expanded) return;
        const figure = event.currentTarget.closest("figure");
        const viewport = figure?.closest(".scroll-area");
        if (
          figure &&
          viewport &&
          figure.getBoundingClientRect().top <
            viewport.getBoundingClientRect().bottom
        )
          figure.scrollIntoView({ block: "nearest" });
      }}
      onError={() => setUnavailable(true)}
    />
  );
  return (
    <figure>
      {unavailable ? (
        <p role="alert">
          Preview unavailable. The media link may have expired.
        </p>
      ) : (
        <button
          className="result-image"
          aria-label="View generated image"
          onClick={() => setExpanded(true)}
        >
          {picture}
        </button>
      )}
      <figcaption className="flex gap-2 flex-wrap">
        {!unavailable && (
          <button className="secondary" onClick={() => setExpanded(true)}>
            <Expand size={15} />
            Expand
          </button>
        )}
        <button disabled={saving} className="secondary" onClick={download}>
          <ArrowDownToLine size={16} />
          {saving ? "Saving…" : "Download"}
        </button>
      </figcaption>
      {failed && (
        <p role="alert">
          Direct download unavailable.{" "}
          <a href={media.url} target="_blank" rel="noreferrer">
            Open the file to save it
          </a>
        </p>
      )}
      {expanded && (
        <Dialog title="Image preview" wide onClose={() => setExpanded(false)}>
          {picture}
        </Dialog>
      )}
    </figure>
  );
}

function progress(view?: Snapshot) {
  if (!view) return "Sending to fal…";
  if (view.phase === "cancelling") return "Cancelling…";
  if (view.status === "queued") return "Queued by fal…";
  return view.activity || "Agent working…";
}

export function Thread({ s }: { s: Studio }) {
  const bottom = useRef<HTMLDivElement>(null);
  const turns = s.chat!.turns;
  const last = s.last;
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [
    s.chat?.id,
    turns.length,
    last?.snapshot?.phase,
    last?.snapshot?.review?.stage,
    last?.snapshot?.media.length,
    last?.error,
  ]);
  return (
    <div className="thread wrap">
      {turns.map((turn, i) => {
        const view = turn.snapshot;
        const current = i === turns.length - 1;
        const pending = current && s.busy;
        const reply = view && !pending && assistantMessage(view);
        const message = turn.error || view?.error;
        const interrupted = current && turn.retry && !pending && !message;
        return (
          <article key={turn.request.key}>
            <div className="user-prompt">
              {turn.request.image && (
                <img
                  src={turn.request.image}
                  alt="Uploaded reference"
                  referrerPolicy="no-referrer"
                />
              )}
              {turn.request.artifact && <small>Refinement</small>}
              {turn.request.prompt}
              <small>
                {modelLabels[turn.request.model]} · 1 image
                {turn.request.ratio !== "Auto"
                  ? " · " + turn.request.ratio
                  : ""}
              </small>
            </div>
            {turn.decisions?.map((d, j) => (
              <div key={j} className="user-prompt mt-2">
                {d}
              </div>
            ))}
            <div className="agent-head flex items-center gap-2">
              <Mark size={19} />
              Forma
            </div>
            {reply && <p className="agent-text">{reply}</p>}
            {view?.review && (
              <div className="question" role="status">
                <strong>
                  {view.review.stage === "cost"
                    ? "Generation cost approval"
                    : view.review.stage === "approve"
                      ? "Approve the image step"
                      : view.review.readOnly
                        ? "Status update"
                        : view.review.pinned
                          ? "Model pinned"
                          : "Review required"}{" "}
                  · {modelLabels[view.review.model]}
                </strong>
                <p>{view.review.reason}</p>
                {view.review.stage === "cost" && (
                  <p role="note" className="my-3 text-amber-200">
                    {costWarning}
                  </p>
                )}
                {current &&
                  (s.supervised ||
                    view.review.readOnly ||
                    view.review.stage === "cost" ||
                    view.review.stage === "approve") &&
                  (!view.review.token || s.recovery || !s.supervised) && (
                    <button
                      className="subtle"
                      disabled={s.busy}
                      onClick={s.reconnect}
                    >
                      {view.review.readOnly
                        ? "Check generation status"
                        : "Check existing approval"}
                    </button>
                  )}
                {view.review.token &&
                  (!s.recovery ||
                    view.review.stage === "approve" ||
                    view.review.stage === "cost") && (
                    <>
                      <dl className="review-facts">
                        <div>
                          <dt>Output</dt>
                          <dd>1 image</dd>
                        </div>
                        <div>
                          <dt>Requested format</dt>
                          <dd>
                            {matchesTest(turn.request)
                              ? "512 × 512"
                              : turn.request.ratio === "Auto"
                                ? "Automatic"
                                : turn.request.ratio}
                          </dd>
                        </div>
                      </dl>
                      <p>
                        {matchesTest(turn.request)
                          ? testEstimate
                          : "Final price unavailable. Agent and image charges may apply."}
                      </p>
                      {current && (
                        <button
                          className="enter"
                          disabled={s.busy}
                          onClick={() => {
                            if (
                              window.confirm(
                                view.review?.stage === "cost"
                                  ? costWarning +
                                      "\n\nApprove this existing " +
                                      modelLabels[view.review.model] +
                                      " operation and accept the possible charges?"
                                  : "Confirm " +
                                      (view.review?.stage === "approve"
                                        ? "fal approval"
                                        : "plan execution") +
                                      " for 1 image with " +
                                      modelLabels[view.review!.model] +
                                      "? This can spend credits.",
                              )
                            )
                              s.confirm();
                          }}
                        >
                          {view.review.stage === "cost"
                            ? "Approve generation cost"
                            : view.review.stage === "approve"
                              ? "Approve 1 image"
                              : "Generate 1 image"}
                        </button>
                      )}
                    </>
                  )}
              </div>
            )}
            {view?.media
              .filter((m) => /^image\/(jpeg|webp|png)$/i.test(m.mime))
              .slice(0, 1)
              .map((m) => (
                <Result key={m.id + m.url} media={m} current={current} />
              ))}
            {pending && (
              <div role="status" className="status">
                <LoaderCircle className="animate-spin" size={16} />
                {progress(view)}
              </div>
            )}
            {view?.status === "cancelled" && (
              <p role="status">
                Cancelled by fal. Completed work may still be billed.
              </p>
            )}
            {!pending &&
              current &&
              !turn.retry &&
              view?.pending.map((item) => (
                <Inputs key={item.id} item={item} s={s} />
              ))}
            {!pending && (message || interrupted) && (
              <div className="failure" role="alert">
                <TriangleAlert size={17} />
                <div>
                  <p>
                    {message ||
                      "Connection interrupted. Reconnect to check the original task."}
                  </p>
                  {current && turn.retry && (
                    <div className="flex gap-3 flex-wrap mt-2">
                      <button disabled={s.busy} onClick={s.retry}>
                        <RotateCcw size={14} />
                        {turn.retry.action === "resume" ? "Reconnect" : "Retry"}
                      </button>
                      {view && turn.retry.action !== "resume" && (
                        <button disabled={s.busy} onClick={s.reconnect}>
                          Check status
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
            {!pending && !s.waiting && (
              <button
                className="subtle"
                disabled={s.busy}
                onClick={() => s.reuse(turn)}
              >
                <PencilLine size={14} />
                {view?.error ? "Edit & retry" : "Reuse prompt"}
              </button>
            )}
          </article>
        );
      })}
      <div ref={bottom} />
    </div>
  );
}
