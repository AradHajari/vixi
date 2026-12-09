import type { Metadata } from "next";
import { Notice } from "@/components/form-bits";
import { AppShell, Section } from "@/components/shells";
import { MODEL_INFO, PLANS, formatCad } from "@/lib/plans";
import { TOOLSETS } from "@/lib/org-policy";
import { orgView, pendingInvitesFor } from "@/lib/org-view";
import { scimStatus } from "@/lib/scim-admin";
import { requireSession } from "@/lib/session";
import { AuditLog, BillingPanel, InviteForm, InvitationList, LeaveOrDelete, MemberList, PolicyForm, SkillsPanel, SsoPanel } from "./org-admin";
import { CreateOrg, PendingInvites } from "./create-org";
import { ScimPanel } from "./scim-panel";

export const metadata: Metadata = { title: "Team" };
export const dynamic = "force-dynamic";

type Invites = Awaited<ReturnType<typeof pendingInvitesFor>>;
type Policy = NonNullable<Awaited<ReturnType<typeof orgView>>>["policy"];

/** Not in a team yet: invitations to answer and a form to start one. */
function NoTeam({ invites, emailVerified }: { invites: Invites; emailVerified: boolean }) {
  return (
    <AppShell active="/org">
      <h1 className="display text-[40px]">Team</h1>
      <p className="muted text-[17px] mt-2 mb-10">
        Bring your organization onto Vixi: one bill, single sign-on, shared skills and the guardrails you choose. Everyone keeps their own
        private Vixi.
      </p>
      {invites.length > 0 ? (
        <Section title="Invitations" description="Join a team you've been invited to.">
          <PendingInvites invites={invites} />
        </Section>
      ) : null}
      <Section title="Start a team" description="You'll be its owner. Invite people once it's set up.">
        <CreateOrg emailVerified={emailVerified} />
      </Section>
    </AppShell>
  );
}

function approvalsText(floor: string): string {
  if (floor === "manual") return "Vixi asks before every risky action";
  if (floor === "smart") return "at least smart approvals";
  return "your choice";
}

/** The team's guardrails as a member sees them (admins get the form). */
function PolicySummary({ policy }: { policy: Policy }) {
  const toolLabel = new Map(TOOLSETS.map((t) => [t.id, t.label]));
  return (
    <ul className="grid gap-2 text-[15px]">
      <li>
        Models:{" "}
        {policy.allowedModels.length ? policy.allowedModels.map((id) => MODEL_INFO[id]?.label ?? id).join(", ") : "your plan's models"}
      </li>
      <li>
        Approvals:{" "}
        {approvalsText(policy.approvalFloor)}
      </li>
      <li>
        Turned off for the team:{" "}
        {policy.disabledToolsets.length ? policy.disabledToolsets.map((t) => toolLabel.get(t) ?? t).join(", ") : "nothing"}
      </li>
    </ul>
  );
}

export default async function OrgPage({ searchParams }: { searchParams: Promise<{ checkout?: string }> }) {
  const session = await requireSession("/org");
  const { checkout } = await searchParams;
  const view = await orgView(session.user.id);

  if (!view) {
    const invites = await pendingInvitesFor(session.user.email);
    return <NoTeam invites={invites} emailVerified={session.user.emailVerified} />;
  }

  const { membership: m, isAdmin } = view;
  // Models any plan offers; a policy can only narrow what each member's plan gives.
  const models = Object.keys(MODEL_INFO).filter((id) => Object.values(PLANS).some((p) => p.models.includes(id)));
  return (
    <AppShell active="/org">
      <h1 className="display text-[40px]">{m.orgName}</h1>
      <p className="muted text-[17px] mt-2 mb-10">
        You&apos;re {view.isOwner ? "an owner" : isAdmin ? "an admin" : "a member"} of this team. Your Vixi stays private: admins set
        guardrails and see the activity log, never your conversations, files or memory.
      </p>
      {checkout === "success" ? (
        <div className="mb-8">
          <Notice kind="success">Thanks! The Team plan is active. Everyone&apos;s Vixi picks it up in a moment.</Notice>
        </div>
      ) : null}

      <Section title="People" description={isAdmin ? "Owners and admins manage the team. Members use it." : undefined}>
        <MemberList orgId={m.orgId} me={session.user.id} canManage={isAdmin} isOwner={view.isOwner} members={view.members} />
        {isAdmin && view.invitations ? (
          <div className="mt-8 grid gap-6">
            <InviteForm orgId={m.orgId} isOwner={view.isOwner} />
            <InvitationList invitations={view.invitations} />
          </div>
        ) : null}
      </Section>

      <Section
        title="Guardrails"
        description="Applied to every member's Vixi the next time it starts. Members can be stricter on their own, never looser."
      >
        {isAdmin ? (
          <PolicyForm
            initial={view.policy}
            models={models.map((id) => ({ id, label: MODEL_INFO[id]?.label ?? id }))}
            toolsets={TOOLSETS.map((t) => ({ id: t.id, label: t.label }))}
          />
        ) : (
          <PolicySummary policy={view.policy} />
        )}
      </Section>

      <Section
        title="Team skills"
        description="Know-how every member's Vixi can use: how your team does things. Read-only for members' agents; admins edit them here."
      >
        <SkillsPanel initial={view.skills} canEdit={isAdmin} />
      </Section>

      {isAdmin && view.providers ? (
        <Section title="Single sign-on" description="Let people sign in with your company's identity provider (OIDC or SAML).">
          <SsoPanel orgId={m.orgId} providers={view.providers} origin={new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin} />
        </Section>
      ) : null}

      {isAdmin ? (
        <Section title="Directory sync" description="Add and remove people automatically from your identity provider (SCIM 2.0).">
          <ScimPanel initial={await scimStatus(m.orgId)} />
        </Section>
      ) : null}

      {isAdmin && view.billing ? (
        <Section
          title="Team plan"
          description={`${formatCad(PLANS.team.priceCents.month)} per member a month, or ${formatCad(PLANS.team.priceCents.year)} a year. Seats follow the team: adding or removing someone adjusts the bill.`}
        >
          <BillingPanel billing={view.billing} members={view.members.length} canBuy={view.isOwner || isAdmin} />
        </Section>
      ) : null}

      {isAdmin ? (
        <Section title="Activity" description="Sign-ins, membership and setting changes, and when members' agents took on new guardrails.">
          <AuditLog />
        </Section>
      ) : null}

      <Section title={view.isOwner ? "Leave or delete the team" : "Leave the team"}>
        <LeaveOrDelete orgId={m.orgId} orgName={m.orgName} isOwner={view.isOwner} sole={view.members.length === 1} />
      </Section>
    </AppShell>
  );
}
