import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { resolve, isAbsolute } from "node:path";
import { createHash } from "node:crypto";

let connection: DatabaseSync | undefined;
export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
export function db() {
  if (connection) return connection;
  const root = process.env.FORMA_DATA_DIR || ".forma";
  if (
    process.env.FORMA_ORIGIN &&
    process.env.NODE_ENV !== "test" &&
    (!isAbsolute(root) ||
      resolve(root).toLowerCase().startsWith(resolve("public").toLowerCase()))
  )
    throw Error("Set a private absolute FORMA_DATA_DIR for HTTPS hosting.");
  const memory = root === ":memory:" && process.env.NODE_ENV === "test";
  if (!memory) mkdirSync(resolve(root), { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(
    memory ? ":memory:" : resolve(root, "studio.sqlite"),
  );
  database.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS hits(bucket TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS window ON hits(bucket,at);
    CREATE TABLE IF NOT EXISTS resources(owner TEXT NOT NULL,kind TEXT NOT NULL,ref TEXT NOT NULL,PRIMARY KEY(owner,kind,ref));
    CREATE TABLE IF NOT EXISTS plan_settings(owner TEXT NOT NULL,plan TEXT PRIMARY KEY,model TEXT NOT NULL,ratio TEXT NOT NULL,exact INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS reviewed_steps(owner TEXT NOT NULL,plan TEXT NOT NULL,revision INTEGER NOT NULL,fingerprint TEXT NOT NULL,PRIMARY KEY(owner,plan));
    CREATE TABLE IF NOT EXISTS cost_answers(plan TEXT PRIMARY KEY, operation TEXT UNIQUE NOT NULL, input TEXT UNIQUE NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS run_plans(owner TEXT NOT NULL, response TEXT NOT NULL, conversation TEXT NOT NULL, plan_id TEXT NOT NULL, input TEXT, PRIMARY KEY(owner,response));
    CREATE TABLE IF NOT EXISTS reviews(plan TEXT PRIMARY KEY,at INTEGER NOT NULL,owner TEXT NOT NULL,revision INTEGER NOT NULL,stage TEXT NOT NULL);
  `);
  connection = database;
  return database;
}
function atomic(fn: () => boolean) {
  const d = db();
  d.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    d.exec("COMMIT");
    return result;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}
export function take(bucket: string, limit: number, windowMs: number) {
  return atomic(() => {
    const now = Date.now();
    db()
      .prepare("DELETE FROM hits WHERE bucket=? AND at<=?")
      .run(bucket, now - windowMs);
    const count = db()
      .prepare("SELECT COUNT(*) AS n FROM hits WHERE bucket=?")
      .get(bucket);
    if (Number(count?.n) >= limit) return false;
    db().prepare("INSERT INTO hits VALUES (?,?)").run(bucket, now);
    return true;
  });
}
export function remember(owner: string, kind: string, ref: string) {
  db()
    .prepare("INSERT OR IGNORE INTO resources VALUES(?,?,?)")
    .run(owner, kind, digest(ref));
}
export function owns(owner: string, kind: string, ref: string) {
  return Boolean(
    db()
      .prepare("SELECT 1 FROM resources WHERE owner=? AND kind=? AND ref=?")
      .get(owner, kind, digest(ref)),
  );
}
export function allowance() {
  const n = Number(process.env.FORMA_DAILY_LIMIT?.trim() || "1");
  return Number.isInteger(n) && n >= 0 && n <= 20 ? n : 0;
}
// Reserve before dispatch, including when the provider acknowledgement is lost.
// One plan can advance once from a reviewed start to a reviewed checkpoint.
export function reserve(
  owner: string,
  id: string,
  revision: number,
  stage: "start" | "approve",
  continuation: boolean,
) {
  return atomic(() => {
    const limit = allowance();
    if (!limit) return false;
    const plan = digest(id);
    const old = db()
      .prepare("SELECT owner,revision,stage FROM reviews WHERE plan=?")
      .get(plan);
    if (old) {
      if (
        !continuation ||
        old.owner !== owner ||
        old.revision !== revision ||
        old.stage !== "start" ||
        stage !== "approve"
      )
        return false;
      db().prepare("UPDATE reviews SET stage='approve' WHERE plan=?").run(plan);
      return true;
    }
    if (continuation) return false;
    const now = Date.now();
    const count = db()
      .prepare("SELECT COUNT(*) AS n FROM reviews WHERE at>?")
      .get(now - 86400000);
    if (Number(count?.n) >= limit) return false;
    db()
      .prepare("INSERT INTO reviews VALUES (?,?,?,?,?)")
      .run(plan, now, owner, revision, stage);
    return true;
  });
}

// Persist the provider plan locator separately. The original reservation uses
// a one-way digest, which cannot be used as an SDK plan ID.
export function rememberRun(
  owner: string,
  response: string,
  conversation: string,
  plan: string,
  input?: string,
) {
  const key = digest(response),
    conv = digest(conversation);
  db()
    .prepare(
      "INSERT OR IGNORE INTO run_plans(owner,response,conversation,plan_id) VALUES (?,?,?,?)",
    )
    .run(owner, key, conv, plan);
  const row = db()
    .prepare(
      "SELECT plan_id,conversation,input FROM run_plans WHERE owner=? AND response=?",
    )
    .get(owner, key);
  if (row?.plan_id !== plan || row.conversation !== conv)
    throw Error("Conflicting run identity");
  if (input) {
    if (row.input && row.input !== digest(input))
      throw Error("Conflicting approval identity");
    db()
      .prepare("UPDATE run_plans SET input=? WHERE owner=? AND response=?")
      .run(digest(input), owner, key);
  }
}

// runs.answer has no SDK idempotency option. Claim the entire approved plan
// once before the POST, retaining the claim on timeouts or ambiguous failures.
export function claimCost(
  owner: string,
  planId: string,
  revision: number,
  operation: string,
  input: string,
) {
  return atomic(() => {
    if (!allowance()) return false;
    const plan = digest(planId);
    if (
      !db()
        .prepare(
          "SELECT 1 FROM reviews WHERE owner=? AND plan=? AND revision=? AND stage='approve'",
        )
        .get(owner, plan, revision)
    )
      return false;
    return (
      db()
        .prepare("INSERT OR IGNORE INTO cost_answers VALUES(?,?,?,?)")
        .run(plan, digest(operation), digest(input), Date.now()).changes === 1
    );
  });
}
