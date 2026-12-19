import { z } from "zod";
import { handler, json, parseBody } from "@/lib/api";
import { requireOrgAdmin } from "@/lib/org-api";
import { createTeamCheckout } from "@/lib/stripe/org-billing";

export const dynamic = "force-dynamic";

const Body = z.object({ interval: z.enum(["month", "year"]) });

export const POST = handler(async (req: Request) => {
  const { user, m } = await requireOrgAdmin(req);
  const { interval } = await parseBody(req, Body);
  return json({ url: await createTeamCheckout(user, m.orgId, interval) });
});
