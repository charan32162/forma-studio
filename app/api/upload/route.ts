import {
  fileIssue,
  matchesImage,
  uploadLimit,
  imageUrl,
} from "../../../lib/protocol.ts";
import { client, requestError } from "../../../lib/server/agent.ts";
import { guard, problem, readBytes } from "../../../lib/server/http.ts";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const blocked = guard(req, "upload");
  if (blocked) return blocked;
  if (process.env.FORMA_ORIGIN)
    return problem("Uploads are disabled in this workspace.", 403);
  if (process.env.FORMA_RECOVER_ONLY === "1")
    return problem("Uploads are disabled during recovery.", 403);
  const type = req.headers.get("content-type") ?? "";
  const bytes = await readBytes(req, uploadLimit);
  if (!bytes) return problem("Image exceeds 8 MB.", 413);
  const issue = fileIssue({ size: bytes.length, type });
  if (issue || !matchesImage(bytes, type))
    return problem(issue || "File contents do not match the image type.");
  const image = new File([bytes], "reference." + type.split("/")[1], { type });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const url = await Promise.race([
      client().storage.upload(image),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Upload timed out")), 45000);
      }),
    ]);
    if (!imageUrl.safeParse(url).success)
      return problem("Unexpected upload URL.", 502);
    return Response.json({ url });
  } catch (e) {
    return problem(requestError(e).message, 502);
  } finally {
    clearTimeout(timer);
  }
}
