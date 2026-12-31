import { parseEnv } from "node:util";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fork } from "node:child_process";
const env = parseEnv(readFileSync(".env.local", "utf8"));
if (
  !env.FAL_KEY ||
  (process.env.FAL_KEY && process.env.FAL_KEY !== env.FAL_KEY)
)
  throw Error(
    "Check the local fal key and remove any conflicting shell override.",
  );
const recover = process.argv.includes("--recover");
const localCostReview =
  recover && !process.env.FORMA_ORIGIN && !env.FORMA_ORIGIN;
const server = fork(
  createRequire(import.meta.url).resolve("next/dist/bin/next"),
  ["start", "-H", "127.0.0.1", "-p", "3190"],
  {
    execArgv: [],
    env: {
      ...process.env,
      FORMA_SUPERVISED: "1",
      FORMA_RECOVER_ONLY: recover ? "1" : "0",
      FORMA_LOCAL_COST_REVIEW: localCostReview ? "visible-single" : "",
      FORMA_DAILY_LIMIT:
        env.FORMA_DAILY_LIMIT === "0" || process.env.FORMA_DAILY_LIMIT === "0"
          ? "0"
          : "1",
      FORMA_ORIGIN: "",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
);
server.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
