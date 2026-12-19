import { z } from "zod";
import { handler, json, parseBody, requireUser } from "@/lib/api";
import { createWebSession } from "@/lib/web-session";

export const dynamic = "force-dynamic";

const Body = z.object({ next: z.string().min(1).max(2048) });

/** Bearer only (the mobile app). `{ next }` → `{ url }`, a one-time link valid for 60 seconds. */
export const POST = handler(async (req: Request) => {
  const u = await requireUser(req);
  const { next } = await parseBody(req, Body);
  const { url } = await createWebSession(u, next);
  return json({ url });
});
