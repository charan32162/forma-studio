import test from "node:test";
import assert from "node:assert/strict";
import { checkFal } from "../scripts/check-fal.mts";

const key = "fixture:secret";

test("the access check only lists Agent models with one authenticated GET", async () => {
  const calls: string[] = [];
  const result = await checkFal(key, undefined, async (url, init) => {
    calls.push(String(url));
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("authorization"), "Key " + key);
    return Response.json([{ id: "sample", label: "fixture" }]);
  });
  assert.deepEqual(calls, [
    "https://fal.ai/api/agent-v2/sdk/agent/models/agent",
  ]);
  assert.equal(result.ok, true);
  assert.doesNotMatch(result.message, /fixture|secret/);
});

test("a missing, malformed or overridden key stops the check before HTTP", async () => {
  let calls = 0;
  for (const [local, shell] of [
    [undefined, undefined],
    ["bad", undefined],
    [key, "other"],
  ]) {
    const result = await checkFal(local, shell, async () => {
      calls++;
      throw new Error("unreachable");
    });
    assert.equal(result.ok, false);
  }
  assert.equal(calls, 0);
});

test("the SDK check separates permissions, billing and network failures without leaking errors", async () => {
  for (const [status, code, expected] of [
    [401, "invalid_key", /server key.*401/],
    [403, "forbidden", /403.*AGENT/],
    [403, "balance_exhausted", /403.*credits/],
    [403, "spending_limit", /403.*billing/],
    [403, "account_locked", /403.*billing/],
    [429, "too_many_requests", /rate limiting/],
    [200, "unexpected_response", /unverified/],
    [0, "ENOTFOUND", /DNS.*unverified/],
  ] as const) {
    let count = 0;
    const result = await checkFal(key, key, async () => {
      count++;
      if (!status) throw new Error(key, { cause: { code } });
      return Response.json({ error: { code, message: key } }, { status });
    });
    assert.equal(count, 1);
    assert.equal(result.ok, false);
    assert.match(result.message, expected);
    assert.doesNotMatch(result.message, /fixture|secret/);
  }
});
