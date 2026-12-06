import { handler, json } from "@/lib/api";
import { requireOrgAdmin } from "@/lib/org-api";
import { createTeamPortal } from "@/lib/stripe/org-billing";

export const dynamic = "force-dynamic";

export const POST = handler(async (req: Request) => {
  const { m } = await requireOrgAdmin(req);
  return json({ url: await createTeamPortal(m.orgId) });
});
