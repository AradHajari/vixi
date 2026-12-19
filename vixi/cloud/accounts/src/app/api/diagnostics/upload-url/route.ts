import { z } from "zod";
import { handler, json, parseBody } from "@/lib/api";
import { createUpload } from "@/lib/diagnostics";
import { requireCaller } from "@/lib/diagnostics-caller";

export const dynamic = "force-dynamic";

const Body = z.object({ contentType: z.string(), sizeBytes: z.number() });

/** A one-time upload URL for a diagnostics bundle (src/lib/diagnostics.ts). Instance token, session or Bearer. */
export const POST = handler(async (req: Request) => {
  const caller = await requireCaller(req);
  return json(await createUpload(caller, await parseBody(req, Body)));
});
