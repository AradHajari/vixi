import { ApiError, handler, json, requireUser } from "@/lib/api";
import { isInApp } from "@/lib/in-app";
import { createPortal } from "@/lib/stripe/billing";

export const dynamic = "force-dynamic";

export const POST = handler(async (req: Request) => {
  // Store rules: no billing portal from inside the apps (CONTRACT.md "In-app purchases").
  if (isInApp(req.headers)) throw new ApiError(403, "in_app", "Billing isn't managed from inside the Vixi app.");
  const u = await requireUser(req);
  return json({ url: await createPortal(u) });
});
