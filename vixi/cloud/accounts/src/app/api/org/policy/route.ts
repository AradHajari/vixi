import { handler, json } from "@/lib/api";
import { getPolicy, requireMember, requireOrgAdmin, setPolicy } from "@/lib/org-api";

export const dynamic = "force-dynamic";

/** Members see the policy their agent follows; admins change it. */
export const GET = handler(async (req: Request) => {
  const { m } = await requireMember(req);
  return json({ policy: await getPolicy(m.orgId) });
});

export const PUT = handler(async (req: Request) => {
  const { user, m } = await requireOrgAdmin(req);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  return json({ policy: await setPolicy(user, m.orgId, body) });
});
