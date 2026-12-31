import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createFalClient } from "@fal-ai/client";
import { requestError } from "../lib/server/agent.ts";

const modelList = "https://fal.ai/api/agent-v2/sdk/agent/models/agent";

export async function checkFal(
  localKey: string | undefined,
  shellKey: string | undefined,
  transport: typeof fetch,
) {
  const key = localKey?.trim();
  if (!key || !/^[^\s:]+:[^\s:]+$/.test(key))
    return {
      ok: false,
      message: "Missing or malformed FAL_KEY.",
    };
  if (shellKey !== undefined && shellKey.trim() !== key)
    return {
      ok: false,
      message:
        "The shell overrides FAL_KEY in .env.local. Resolve the mismatch before checking access.",
    };

  let status: number | undefined;
  let attempted = false;
  let dnsFailed = false;
  const { agent } = createFalClient({
    credentials: key,
    retry: { maxRetries: 0 },
    // Fail closed if a future SDK changes the endpoint or operation.
    fetch: async (url, init) => {
      if (
        attempted ||
        String(url) !== modelList ||
        init?.method !== "GET" ||
        init.body != null
      )
        throw new Error("Unexpected SDK request");
      attempted = true;
      try {
        const response = await transport(url, { ...init, redirect: "error" });
        status = response.status;
        return response;
      } catch (error) {
        const cause = error instanceof Error ? error.cause : undefined;
        dnsFailed =
          !!cause &&
          typeof cause === "object" &&
          "code" in cause &&
          (cause.code === "ENOTFOUND" || cause.code === "EAI_AGAIN");
        throw error;
      }
    },
  });
  try {
    const models = await agent.models.listAgentModels({ timeoutMs: 15000 });
    if (
      !Array.isArray(models) ||
      !models.every((m) => typeof m?.id === "string")
    )
      return {
        ok: false,
        message: "Unexpected model list response. Access is unverified.",
      };
    return {
      ok: true,
      message: `Agent model list accessible. Returned ${models.length} reasoning models. Generation and billing permissions were not tested.`,
    };
  } catch (error) {
    if (status !== undefined) {
      const { message } = requestError(error);
      return {
        ok: false,
        message: message.includes(`(${status})`)
          ? message
          : `HTTP ${status}. ${message}`,
      };
    }
    const reason = dnsFailed
      ? "DNS lookup failed for fal.ai."
      : attempted
        ? "No HTTP response from fal.ai."
        : "Unexpected SDK request blocked.";
    return {
      ok: false,
      message: reason + " Authentication remains unverified.",
    };
  }
}

if (import.meta.main) {
  try {
    const env = existsSync(".env.local")
      ? parseEnv(readFileSync(".env.local", "utf8"))
      : process.env;
    const result = await checkFal(env.FAL_KEY, process.env.FAL_KEY, fetch);
    console.log(result.message);
    if (!result.ok) process.exitCode = 1;
  } catch {
    console.error(
      "Unable to run the fal check. Check .env.local and installed dependencies.",
    );
    process.exitCode = 1;
  }
}
