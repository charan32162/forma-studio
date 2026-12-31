import { db, digest } from "./store.ts";
import { matchesTest, perfumeTest } from "../supervised.ts";
import { textModels } from "../models.ts";
import { ratios, type Create } from "../protocol.ts";

// Store only settings needed to verify a resumed checkpoint, never the brief.
export function rememberSettings(owner: string, plan: string, request: Create) {
  db()
    .prepare("INSERT OR IGNORE INTO plan_settings VALUES(?,?,?,?,?)")
    .run(
      owner,
      digest(plan),
      request.model,
      request.ratio,
      Number(matchesTest(request)),
    );
  const saved = reviewSettings(owner, plan);
  if (
    !saved ||
    saved.model !== request.model ||
    saved.ratio !== request.ratio ||
    matchesTest(saved) !== matchesTest(request)
  )
    throw Error("Conflicting review settings");
}

export function reviewSettings(
  owner: string,
  plan: string,
): Create | undefined {
  const row = db()
    .prepare(
      "SELECT model,ratio,exact FROM plan_settings WHERE owner=? AND plan=?",
    )
    .get(owner, digest(plan));
  const base = { action: "create" as const, key: crypto.randomUUID() };
  if (!row) {
    if (process.env.FORMA_SUPERVISED === "1" && !process.env.FORMA_ORIGIN)
      return { ...base, ...perfumeTest };
    return;
  }
  const model = textModels.find((m) => m === row.model);
  const ratio = ratios.find((r) => r === row.ratio);
  if (!model || !ratio) return;
  if (
    row.exact === 1 &&
    model === perfumeTest.model &&
    ratio === perfumeTest.ratio
  )
    return { ...base, ...perfumeTest };
  if (row.exact !== 0 || process.env.FORMA_SUPERVISED === "1") return;
  return { ...base, model, ratio, prompt: "" };
}
