import test from "node:test";
import assert from "node:assert/strict";
import { POST as login } from "../app/api/auth/login/route.ts";
import { POST as logout } from "../app/api/auth/logout/route.ts";
import { POST as agent } from "../app/api/agent/route.ts";
import { POST as cost } from "../app/api/cost/route.ts";
import { POST as upload } from "../app/api/upload/route.ts";
import { encodePassword } from "../lib/server/password.ts";
import { sessionId } from "../lib/server/auth.ts";
import { db } from "../lib/server/store.ts";
const origin = "https://studio.example.org";
function request(password = "", cookie = "", site = origin) {
  return new Request(origin, {
    method: "POST",
    body: JSON.stringify({ user: "test", password }),
    headers: {
      "x-forma": "studio",
      host: new URL(origin).host,
      origin: site,
      cookie,
    },
  });
}
test("reviewer login, HTTPS origin, cookie expiry, revocation and rate limits", async () => {
  const pass = crypto.randomUUID();
  Object.assign(process.env, {
    NODE_ENV: "test",
    FORMA_DATA_DIR: ":memory:",
    FORMA_ORIGIN: origin,
    FORMA_REVIEWER_LOGIN: "test",
    FORMA_REVIEWER_HASH: await encodePassword(pass),
    FAL_KEY: "",
  });
  for (const route of [agent, cost, upload]) {
    assert.equal((await route(request())).status, 401);
    assert.equal(
      (await route(request("", "", "https://other.example.org"))).status,
      403,
    );
  }
  assert.equal((await login(request("invalid"))).status, 401);
  const result = await login(request(pass));
  assert.equal(result.status, 204);
  const header = result.headers.get("set-cookie")!;
  assert.ok(
    header.startsWith("__Host-forma=") &&
      ["Secure", "HttpOnly", "SameSite=Strict", "Path=/"].every((v) =>
        header.includes(v),
      ),
  );
  const cookie = header.split(";")[0];
  assert.ok(sessionId(request("", cookie).headers));
  assert.equal((await logout(request("", cookie))).status, 204);
  assert.equal(sessionId(request("", cookie).headers), undefined);
  const expired = (await login(request(pass))).headers.get("set-cookie")!;
  db().exec("UPDATE sessions SET expires=0");
  assert.equal(sessionId(request("", expired).headers), undefined);
  for (let i = 0; i < 8; i++) await login(request());
  assert.equal((await login(request(pass))).status, 429);
});
