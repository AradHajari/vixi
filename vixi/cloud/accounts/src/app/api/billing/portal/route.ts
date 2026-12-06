import { handler, json, requireUser } from "@/lib/api";
import { createPortal } from "@/lib/stripe/billing";

export const dynamic = "force-dynamic";

export const POST = handler(async (req: Request) => {
  const u = await requireUser(req);
  return json({ url: await createPortal(u) });
});
