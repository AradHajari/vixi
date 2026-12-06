import { ApiError, handler, json, parseBody } from "@/lib/api";
import { CreateShare, createShare, FILE_MAX_BYTES, listShares, requireShareOwner } from "@/lib/shares";

export const dynamic = "force-dynamic";

/** Base64 of the largest file plus the JSON around it. */
const MAX_BODY_BYTES = Math.ceil((FILE_MAX_BYTES * 4) / 3) + 64 * 1024;

/** The caller's share links, newest first (`?sessionId=` narrows to one chat). */
export const GET = handler(async (req: Request) => {
  const owner = await requireShareOwner(req);
  const sessionId = new URL(req.url).searchParams.get("sessionId")?.slice(0, 200) || undefined;
  return json({ shares: await listShares(owner.userId, { sessionId }) });
});

/** Upload a chat snapshot or a file and get its public link. */
export const POST = handler(async (req: Request) => {
  const owner = await requireShareOwner(req);
  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) throw new ApiError(413, "too_large", "Files up to 25 MB can be shared.");
  const body = await parseBody(req, CreateShare);
  return json(await createShare(owner, body), { status: 201 });
});
