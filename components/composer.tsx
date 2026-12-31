import {
  ArrowUp,
  ChevronDown,
  Ratio as RatioIcon,
  LoaderCircle,
  Square,
} from "lucide-react";
import type { Studio } from "./use-studio";
import { ratios, type Ratio } from "../lib/protocol";

import { textModels, modelLabels, type ImageModel } from "../lib/models";

export function Composer({ s }: { s: Studio }) {
  const locked = s.busy || s.waiting || !s.ready;
  const canCancel = s.busy && s.last?.snapshot && !s.last.snapshot.stopped;
  return (
    <>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void s.submit();
        }}
        onDrop={(e) => e.preventDefault()}
      >
        <textarea
          ref={s.textBox}
          aria-label="Creative prompt"
          maxLength={4000}
          disabled={locked}
          rows={2}
          placeholder={
            s.waiting
              ? "Finish the current request to continue…"
              : "Describe the image you’d like to create…"
          }
          value={s.prompt}
          onChange={(e) => s.setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              void s.submit();
            }
          }}
        />
        <div className="tools flex items-center gap-1.5 flex-wrap">
          <label className="tool ratio model-picker" title={s.model}>
            {modelLabels[s.model]}
            <ChevronDown size={13} />
            <select
              aria-label="Image model"
              value={s.model}
              disabled={locked}
              onChange={(e) => s.setModel(e.target.value as ImageModel)}
            >
              {textModels.map((id) => (
                <option value={id} key={id}>
                  {modelLabels[id]}
                </option>
              ))}
            </select>
          </label>
          <label className="tool ratio" title="Preferred aspect ratio">
            <RatioIcon size={17} />
            {s.ratio}
            <ChevronDown size={13} />
            <select
              disabled={locked}
              aria-label="Aspect ratio"
              value={s.ratio}
              onChange={(e) => s.setRatio(e.target.value as Ratio)}
            >
              {ratios.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
          {s.prompt.length > 3600 && (
            <small className="text-muted">{4000 - s.prompt.length}</small>
          )}
          {canCancel ? (
            <button
              type="button"
              className="send"
              aria-label="Cancel generation"
              disabled={s.last?.snapshot?.phase === "cancelling"}
              onClick={s.cancel}
            >
              <Square fill="currentColor" size={15} />
            </button>
          ) : (
            <button
              type="submit"
              className="send"
              aria-label="Send prompt"
              title="Prepare an image plan for review"
              disabled={locked || !s.prompt.trim()}
            >
              {s.busy ? (
                <LoaderCircle size={20} className="animate-spin" />
              ) : (
                <ArrowUp size={22} strokeWidth={2.2} />
              )}
            </button>
          )}
        </div>
      </form>
      {s.notice && (
        <p className="notice" role="alert">
          {s.notice}
        </p>
      )}
    </>
  );
}
