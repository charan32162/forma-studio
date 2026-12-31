import { randomBytes, timingSafeEqual } from "node:crypto";
import { db, digest } from "./store.ts";
import { verifyPassword } from "./password.ts";

const lifetime = 4 * 60 * 60;
export function deploymentOrigin() {
  const raw = process.env.FORMA_ORIGIN;
  if (!raw) return "";
  try {
    const u = new URL(raw);
    if (
      u.protocol === "https:" &&
      u.origin === raw &&
      !u.username &&
      !u.password
    )
      return u.origin;
  } catch {}
  return "invalid";
}
export function validHost(host: string | null) {
  const origin = deploymentOrigin();
  if (!host || origin === "invalid") return false;
  return origin
    ? host === new URL(origin).host
    : /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
}
export function validOrigin(req: Request) {
  const host = req.headers.get("host");
  return (
    validHost(host) &&
    req.headers.get("origin") === (deploymentOrigin() || "http://" + host) &&
    req.headers.get("x-forma") === "studio" &&
    (!req.headers.has("sec-fetch-site") ||
      req.headers.get("sec-fetch-site") === "same-origin")
  );
}
function credentials() {
  const user = process.env.FORMA_REVIEWER_LOGIN?.trim();
  const hash = process.env.FORMA_REVIEWER_HASH;
  if (!user || !hash || !/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(hash)) return;
  return { user, hash };
}
export function configured() {
  return !!credentials();
}
export async function authenticate(user: string, password: string) {
  const config = credentials();
  if (!config) return false;
  const correct = await verifyPassword(password, config.hash);
  return (
    timingSafeEqual(
      Buffer.from(digest(user.trim())),
      Buffer.from(digest(config.user)),
    ) && correct
  );
}
export function ownerId() {
  const c = credentials();
  if (!c) throw Error("Reviewer is not provisioned");
  return digest(JSON.stringify([c.user, c.hash, process.env.FAL_KEY?.trim()]));
}
export function cookieName() {
  return deploymentOrigin() ? "__Host-forma" : "forma-local";
}
function cookie(value: string, age: number) {
  return (
    cookieName() +
    "=" +
    value +
    "; HttpOnly; Path=/; SameSite=Strict; Max-Age=" +
    age +
    (deploymentOrigin() ? "; Secure" : "")
  );
}
export function issueCookie() {
  const token = randomBytes(32).toString("hex");
  const now = Date.now();
  db().prepare("DELETE FROM sessions WHERE expires<=?").run(now);
  db()
    .prepare("INSERT INTO sessions VALUES(?,?,?)")
    .run(digest(token), ownerId(), now + lifetime * 1000);
  return cookie(token, lifetime);
}
export function sessionId(headers: Pick<Headers, "get">) {
  if (!validHost(headers.get("host")) || !configured()) return;
  const prefix = cookieName() + "=";
  const token = headers
    .get("cookie")
    ?.split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith(prefix))
    ?.slice(prefix.length);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return;
  const id = digest(token);
  if (
    db()
      .prepare("SELECT 1 FROM sessions WHERE id=? AND owner=? AND expires>?")
      .get(id, ownerId(), Date.now())
  )
    return id;
}
export function revoke(headers: Headers) {
  const id = sessionId(headers);
  if (id) db().prepare("DELETE FROM sessions WHERE id=?").run(id);
  return cookie("", 0);
}
