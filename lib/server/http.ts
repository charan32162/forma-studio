import { sessionId, validOrigin } from "./auth.ts";
import { take } from "./store.ts";
export function problem(message: string, status = 400) {
  return Response.json(
    { message },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export function guard(
  req: Request,
  bucket: "agent" | "upload" | "cost" = "agent",
) {
  if (!validOrigin(req))
    return problem(
      "Forma Studio blocked this request locally (403). Check the site address.",
      403,
    );
  if (!sessionId(req.headers))
    return problem("Sign in again to continue.", 401);
  if (!take(bucket, { agent: 90, cost: 24, upload: 8 }[bucket], 60000))
    return problem("Too many requests. Wait a minute.", 429);
  if (!process.env.FAL_KEY?.trim())
    return problem(
      "Add FAL_KEY with AGENT access to .env.local, restart the server, then retry.",
      503,
    );
}

export async function readBytes(req: Request, limit: number) {
  if (Number(req.headers.get("content-length")) > limit || !req.body) return;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
