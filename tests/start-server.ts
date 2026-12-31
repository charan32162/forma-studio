import { randomBytes } from "node:crypto";
import { encodePassword } from "../lib/server/password";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fork } from "node:child_process";
import { createRequire } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import type { FullConfig } from "@playwright/test";

// Keep a direct handle to Next so teardown also works on Windows without taskkill.
export default async function startServer(config: FullConfig) {
  const url = new URL(config.projects[0].use.baseURL!);
  const resolve = createRequire(import.meta.url).resolve;
  process.env.TEST_PASS = randomBytes(24).toString("hex");
  const child = fork(
    resolve("next/dist/bin/next"),
    ["start", "-H", url.hostname, "-p", url.port],
    {
      execArgv: [],
      env: {
        ...process.env,
        FAL_KEY: "",
        FORMA_ORIGIN: "",
        FORMA_DATA_DIR: mkdtempSync(join(tmpdir(), "forma-test-")),
        FORMA_REVIEWER_LOGIN: "review-test",
        FORMA_REVIEWER_PASSWORD: "",
        FORMA_REVIEWER_HASH: await encodePassword(process.env.TEST_PASS),
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  );
  const stop = () => {
    child.kill();
  };
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (child.exitCode !== null)
        throw new Error("Test server exited before startup");
      const ready = await fetch(url, {
        signal: AbortSignal.timeout(10000),
      }).catch(() => null);
      if (ready?.ok) {
        await ready.text();
        return stop;
      }
      await wait(250);
    }
    throw new Error("Timed out starting the test server");
  } catch (error) {
    stop();
    throw error;
  }
}
