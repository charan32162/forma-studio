import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { encodePassword } from "../lib/server/password.ts";
const path = ".env.local";
const content = readFileSync(path, "utf8");
const env = parseEnv(content);
if (
  Object.entries(env).some(
    ([name, value]) => name.startsWith("FORMA_REVIEWER_") && value,
  )
) {
  throw Error(
    "Reviewer already provisioned. To rotate, remove the three reviewer entries first.",
  );
}
const password = randomBytes(30).toString("hex");
const entries = [
  "FORMA_REVIEWER_LOGIN=reviewer-" + randomBytes(4).toString("hex"),
  "FORMA_REVIEWER_PASSWORD=" + password,
  "FORMA_REVIEWER_HASH=" + (await encodePassword(password)),
];
writeFileSync(
  path,
  content
    .replace(/^FORMA_REVIEWER_(LOGIN|PASSWORD|HASH)=\s*$/gm, "")
    .trimEnd() +
    "\n" +
    entries.join("\n") +
    "\n",
  { mode: 0o600 },
);
console.log("Reviewer created privately in .env.local. Restart the server.");
