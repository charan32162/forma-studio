import { z } from "zod";
import {
  validOrigin,
  configured,
  authenticate,
  issueCookie,
  revoke,
} from "../../../../lib/server/auth.ts";
import { problem, readBytes } from "../../../../lib/server/http.ts";
import { take, db } from "../../../../lib/server/store.ts";

// One scrypt job at a time keeps peak memory predictable on a small instance.
let verifying = false;
const input = z
  .object({
    user: z.string().trim().min(1).max(128),
    password: z.string().min(1).max(256),
  })
  .strict();
export async function POST(req: Request) {
  if (!validOrigin(req)) return problem("Request denied.", 403);
  if (!configured())
    return problem("Reviewer access has not been configured.", 503);
  if (!take("login", 8, 15 * 60000))
    return problem("Too many attempts. Try again in 15 minutes.", 429);
  const bytes = await readBytes(req, 2048);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes ?? undefined));
  } catch {
    return problem("Invalid request.");
  }
  const result = input.safeParse(body);
  if (!result.success)
    return problem("Check your reviewer ID and password.", 401);
  if (verifying)
    return problem("A sign-in is in progress. Try again shortly.", 429);
  verifying = true;
  try {
    if (!(await authenticate(result.data.user, result.data.password)))
      return problem("Check your reviewer ID and password.", 401);
  } finally {
    verifying = false;
  }
  db().prepare("DELETE FROM hits WHERE bucket=?").run("login");
  revoke(req.headers);
  return new Response(null, {
    status: 204,
    headers: { "Set-Cookie": issueCookie(), "Cache-Control": "no-store" },
  });
}
