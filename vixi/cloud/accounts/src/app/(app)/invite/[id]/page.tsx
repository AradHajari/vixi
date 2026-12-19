import { and, eq } from "drizzle-orm";
import type { Metadata } from "next";
import { Notice } from "@/components/form-bits";
import { AppShell, Section } from "@/components/shells";
import { getDb } from "@/db";
import { invitation, organization, user } from "@/db/schema/auth";
import { membershipOf } from "@/lib/orgs";
import { requireSession } from "@/lib/session";
import { InviteActions } from "./invite-actions";

export const metadata: Metadata = { title: "Team invitation" };
export const dynamic = "force-dynamic";

export default async function InvitePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireSession(`/invite/${encodeURIComponent(id)}`);
  const rows = await getDb()
    .select({
      email: invitation.email,
      role: invitation.role,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      orgName: organization.name,
      inviter: user.name,
      inviterEmail: user.email,
    })
    .from(invitation)
    .innerJoin(organization, eq(organization.id, invitation.organizationId))
    .innerJoin(user, eq(user.id, invitation.inviterId))
    .where(and(eq(invitation.id, id)))
    .limit(1);
  const inv = rows[0];
  const mine = inv && inv.email.toLowerCase() === session.user.email.toLowerCase();
  const usable = inv && mine && inv.status === "pending" && inv.expiresAt > new Date();
  const current = usable ? await membershipOf(session.user.id) : null;

  return (
    <AppShell active="/org">
      <h1 className="display text-[40px] mb-10">{usable ? `Join ${inv.orgName}` : "Team invitation"}</h1>
      <Section title="Invitation">
        {!inv || (mine && inv.status !== "pending") || (inv && inv.expiresAt <= new Date()) ? (
          <Notice kind="error">This invitation has expired, was withdrawn or was already used. Ask for a new one.</Notice>
        ) : !mine ? (
          <Notice kind="error">
            This invitation was sent to a different email address. Sign out and sign in as that address, or ask for an invitation to{" "}
            {session.user.email}.
          </Notice>
        ) : current ? (
          <Notice>
            You already belong to {current.orgName}. Leave it on the Team page first; an account can be in one team at a time.
          </Notice>
        ) : (
          <div className="grid gap-6">
            <p className="text-[17px]">
              {inv.inviter || inv.inviterEmail} invited you to {inv.orgName} as {inv.role === "admin" ? "an admin" : inv.role === "owner" ? "an owner" : "a member"}.
            </p>
            <ul className="muted text-[15px] grid gap-1 list-disc pl-5">
              <li>Your Vixi gets the team&apos;s plan, skills and guardrails.</li>
              <li>Admins see sign-ins and team changes, never your conversations, files or memory.</li>
              <li>You can leave the team at any time.</li>
            </ul>
            <InviteActions invitationId={id} />
          </div>
        )}
      </Section>
    </AppShell>
  );
}
