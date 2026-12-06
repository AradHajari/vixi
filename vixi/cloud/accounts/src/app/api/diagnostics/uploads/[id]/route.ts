import { z } from "zod";
import { ApiError, handler, json } from "@/lib/api";
import { receiveUpload } from "@/lib/diagnostics";

export const dynamic = "force-dynamic";

/** The upload URL `POST /api/diagnostics/upload-url` issued: its one-time token is the credential. */
export const PUT = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(403, "invalid_upload_url", "This upload link is invalid, used or expired.");
  await receiveUpload(id, new URL(req.url).searchParams.get("token"), req);
  return json({ ok: true });
});
