import assert from "node:assert/strict";
import test, { beforeEach, afterEach } from "node:test";
import { randomBytes } from "node:crypto";
import { hostedConfig } from "../scripts/start-hosted.mts";
import { allowance } from "../lib/server/store.ts";
import { issueCookie } from "../lib/server/auth.ts";
import { POST as upload } from "../app/api/upload/route.ts";
import { POST as agent } from "../app/api/agent/route.ts";
import { GET as health } from "../app/api/health/route.ts";

const initial = { ...process.env };
const host = "review.example.org";
beforeEach(() => {
  Object.assign(process.env, {
    NODE_ENV: "test",
    FORMA_ORIGIN: "https://" + host,
    FORMA_DATA_DIR: "/data",
    FORMA_DAILY_LIMIT: "",
    FORMA_REVIEWER_LOGIN: "test",
    FORMA_REVIEWER_PASSWORD: "",
    FORMA_REVIEWER_HASH:
      randomBytes(16).toString("hex") + ":" + randomBytes(64).toString("hex"),
    RAILWAY_SERVICE_ID: "demo",
    RAILWAY_VOLUME_MOUNT_PATH: "/data",
    FAL_KEY: "fixture:offline",
    PORT: "3210",
  });
});
afterEach(() => {
  process.env = { ...initial };
});

test("hosted mode uses provider port, volume and one plan by default", () => {
  assert.deepEqual(hostedConfig(), { port: "3210", data: "/data", limit: "1" });
  assert.equal(allowance(), 1);
  process.env.FORMA_DAILY_LIMIT = "0";
  assert.equal(hostedConfig().limit, "0");
  assert.equal(allowance(), 0);
});
test("hosted mode refuses an incomplete configuration without logging secrets", () => {
  for (const [key, value] of Object.entries({
    FAL_KEY: "bad",
    FORMA_REVIEWER_LOGIN: "",
    FORMA_REVIEWER_HASH: "bad",
    FORMA_ORIGIN: "http://" + host,
    FORMA_DATA_DIR: ".forma",
    FORMA_REVIEWER_PASSWORD: "do-not-echo",
    FORMA_DAILY_LIMIT: "21",
    PORT: "65536",
    RAILWAY_VOLUME_MOUNT_PATH: "",
  })) {
    const old = process.env[key];
    process.env[key] = value;
    assert.throws(hostedConfig, (error) => {
      assert.doesNotMatch(String(error), /fixture:offline|do-not-echo/);
      return true;
    });
    process.env[key] = old;
  }
});
test("health exposes only readiness", async () => {
  process.env.FORMA_DATA_DIR = ":memory:";
  const response = health();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { ok: true });
});
test("even a signed-in hosted reviewer cannot upload or initiate a reference edit", async () => {
  process.env.FORMA_DATA_DIR = ":memory:";
  const origin = "https://" + host;
  const cookie = issueCookie().split(";")[0];
  const request = (body: string) =>
    new Request(origin, {
      method: "POST",
      body,
      headers: { origin, host, cookie, "x-forma": "studio" },
    });
  const up = await upload(request("image"));
  assert.equal(up.status, 403);
  assert.match(await up.text(), /Uploads are disabled/);
  for (const ref of [
    { image: "https://example.org/photo.png" },
    { artifact: "a", conversation: "c" },
  ]) {
    const result = await agent(
      request(
        JSON.stringify({
          action: "create",
          model: "google/nano-banana-2.1/edit",
          prompt: "Change the background",
          ratio: "1:1",
          key: crypto.randomUUID(),
          ...ref,
        }),
      ),
    );
    assert.equal(result.status, 403);
    assert.match(await result.text(), /Reference editing is disabled/);
  }
});
