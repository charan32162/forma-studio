import { fork } from "node:child_process";
import { createRequire } from "node:module";
import { isAbsolute, resolve } from "node:path";
import { chownSync, mkdirSync, realpathSync } from "node:fs";
import { configured, deploymentOrigin } from "../lib/server/auth.ts";
import { db } from "../lib/server/store.ts";

// Read only runtime variables here. Local development uses a separate launcher.
export function hostedConfig() {
  const env = process.env;
  const origin = deploymentOrigin();
  if (!origin || origin === "invalid")
    throw Error("Set FORMA_ORIGIN to the exact HTTPS origin.");
  if (!configured() || (env.FORMA_REVIEWER_LOGIN?.trim().length ?? 0) > 128)
    throw Error("Set FORMA_REVIEWER_LOGIN and FORMA_REVIEWER_HASH.");
  if (env.FORMA_REVIEWER_PASSWORD)
    throw Error("Remove the plaintext reviewer password from hosting.");
  if (!/^[^\s:]+:[^\s:]+$/.test(env.FAL_KEY?.trim() ?? ""))
    throw Error("Check FAL_KEY.");
  const port = env.PORT ?? "";
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)
    throw Error("Set a valid PORT.");
  const limit = env.FORMA_DAILY_LIMIT?.trim() || "1";
  if (!/^(?:[0-9]|1[0-9]|20)$/.test(limit))
    throw Error("Set FORMA_DAILY_LIMIT from 0 to 20.");
  const data = env.FORMA_DATA_DIR || "/data";
  if (
    !isAbsolute(data) ||
    resolve(data) === "/" ||
    resolve(data).startsWith(resolve("public"))
  )
    throw Error("Set a private absolute FORMA_DATA_DIR.");
  if (
    env.RAILWAY_SERVICE_ID &&
    (resolve(data) !== "/data" || env.RAILWAY_VOLUME_MOUNT_PATH !== "/data")
  )
    throw Error("Attach the Railway volume at /data before starting.");
  return { port, data: resolve(data), limit };
}

if (import.meta.main) {
  const { port, data, limit } = hostedConfig();
  mkdirSync(data, { recursive: true, mode: 0o700 });
  if (realpathSync(data) !== data)
    throw Error("Use a direct mount for storage.");
  // The Node Docker image has a non-root node user. Railway mounts may start as root.
  if (process.getuid?.() === 0) {
    if (data !== "/data") throw Error("The container requires /data.");
    chownSync(data, 1000, 1000);
    process.setgroups!([]);
    process.setgid!(1000);
    process.setuid!(1000);
  }
  process.umask(0o077);
  Object.assign(process.env, {
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    FORMA_DATA_DIR: data,
    FORMA_DAILY_LIMIT: limit,
    FORMA_SUPERVISED: "0",
    FORMA_RECOVER_ONLY: "0",
    FORMA_LOCAL_COST_REVIEW: "",
  });
  // Confirm the service can open its state before listening.
  db().close();
  const server = fork(
    createRequire(import.meta.url).resolve("next/dist/bin/next"),
    ["start", "-H", "0.0.0.0", "-p", port],
    { execArgv: [] },
  );
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, () => server.kill(sig));
  }
  server.on("exit", (code) => {
    process.exitCode = code ?? 1;
  });
}
