import type { Metadata } from "next";
import { AppShell, Section } from "@/components/shells";
import { currentEntitlement, getInstanceForUser, planForUser } from "@/lib/instances";
import { PLANS } from "@/lib/plans";
import { requireSession } from "@/lib/session";
import { DangerZone, KeepAwake, PasskeysCard, PasswordForm, ProfileForm, SessionsCard } from "./sections";

export const metadata: Metadata = { title: "Account" };
export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const session = await requireSession("/account");
  const [plan, ent, inst] = await Promise.all([
    planForUser(session.user.id),
    currentEntitlement(session.user.id),
    getInstanceForUser(session.user.id),
  ]);
  // Only the store can cancel a store subscription; deleting the account does not stop it.
  const storeName = ent.billedBy === "apple" ? "the App Store" : ent.billedBy === "google" ? "Google Play" : null;
  return (
    <AppShell active="/account">
      <h1 className="display text-[40px] mb-10">Account</h1>
      <Section title="Profile" description="Your name appears in Vixi and in emails from us.">
        <ProfileForm name={session.user.name} email={session.user.email} />
      </Section>
      <Section title="Password" description="Use at least 10 characters. Changing it signs you out everywhere else.">
        <PasswordForm />
      </Section>
      <Section title="Passkeys" description="Sign in with Face ID, Touch ID, Windows Hello or a security key instead of a password.">
        <PasskeysCard />
      </Section>
      <Section title="Where you're signed in" description="Sign out of any browser or device you don't recognise.">
        <SessionsCard currentSessionId={session.session.id} />
      </Section>
      {inst && inst.status !== "deleting" ? (
        <Section
          title="Your Vixi"
          description="Vixi rests after 30 minutes without use and wakes when you open it. On Pro you can keep it awake, so scheduled tasks run on time."
        >
          <KeepAwake allowed={PLANS[plan].keepAwake} enabled={inst.keepAwake} />
        </Section>
      ) : null}
      <Section title="Your data" description="Download what your account holds: profile, sign-in methods, devices, plan and activity. Chats, memory and files live in your Vixi; export them there.">
        <a href="/api/account/export" className="btn btn-secondary" download>
          Download account data
        </a>
      </Section>
      <Section
        title="Delete account"
        description={
          storeName
            ? `This deletes your account, your Vixi and everything it stored. It can't be undone. Your plan is billed through ${storeName}: cancel it there first, or it keeps renewing.`
            : "This deletes your account, your Vixi and everything it stored, and cancels your plan. It can't be undone."
        }
      >
        <DangerZone />
      </Section>
    </AppShell>
  );
}
