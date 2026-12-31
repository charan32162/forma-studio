import type { AgentInputRequest, AgentAnswer } from "@fal-ai/client";
import { useState } from "react";
import type { Studio } from "./use-studio";

export function Inputs({ item, s }: { item: AgentInputRequest; s: Studio }) {
  const [issue, setIssue] = useState("");
  if (item.kind !== "clarification") return null;
  return (
    <form
      className="question"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const labels: string[] = [];
        const answers: Extract<AgentAnswer, { kind: "answers" }>["answers"] =
          [];
        for (const [i, q] of item.questions.entries()) {
          const ids = data.getAll("choice-" + i).map(String);
          const text = String(data.get("text-" + i) ?? "").trim();
          if (!ids.length && !text) {
            setIssue("Please answer each question.");
            return;
          }
          labels.push(
            ...q.options.filter((o) => ids.includes(o.id)).map((o) => o.label),
          );
          if (text) labels.push(text);
          answers.push({
            question_id: q.id,
            selected_option_ids: ids,
            ...(text ? { text } : {}),
          });
        }
        s.answer(item.id, { kind: "answers", answers }, labels.join(" · "));
      }}
    >
      <strong>{item.prompt}</strong>
      {item.questions.map((q, i) => (
        <fieldset key={q.id} disabled={s.busy}>
          <legend>{q.text}</legend>
          {q.options.map((o) => (
            <label key={o.id} className="option">
              <input
                type={q.multiple ? "checkbox" : "radio"}
                name={"choice-" + i}
                value={o.id}
              />
              <span>
                {o.label}
                {o.description && <small>{o.description}</small>}
              </span>
            </label>
          ))}
          {q.allow_text && (
            <input
              className="field"
              name={"text-" + i}
              maxLength={2000}
              aria-label={"Answer to " + q.text}
              placeholder="Your answer"
            />
          )}
        </fieldset>
      ))}
      {issue && <p role="alert">{issue}</p>}
      <button className="primary" disabled={s.busy}>
        Continue
      </button>
    </form>
  );
}
