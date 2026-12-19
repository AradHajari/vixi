import { z } from "zod";
import { handler, json, parseBody, requireUser } from "@/lib/api";
import { registerDevice } from "@/lib/push";

export const dynamic = "force-dynamic";

const Body = z.object({
  platform: z.enum(["ios", "android", "web"]),
  token: z.string().trim().min(8).max(4096),
  deviceName: z.string().trim().min(1).max(120),
});

export const POST = handler(async (req: Request) => {
  const u = await requireUser(req);
  const body = await parseBody(req, Body);
  return json(await registerDevice(u.id, body), { status: 201 });
});
