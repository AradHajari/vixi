import { and, eq } from "drizzle-orm";
import pino from "pino";
import type { Stripe } from "stripe";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startMockIdp, type MockIdp } from "../../e2e/mock-idp/server.mjs";
import { GET as auditRoute } from "@/app/api/org/audit/route";
import { GET as getPolicyRoute, PUT as putPolicyRoute } from "@/app/api/org/policy/route";
import { DELETE as deleteSkillRoute } from "@/app/api/org/skills/[id]/route";
import { GET as listSkillsRoute, POST as createSkillRoute } from "@/app/api/org/skills/route";
import { getDb } from "@/db";
import { auditEvent, instance, orgBillingCustomer, orgSettings, orgSubscription } from "@/db/schema/app";
import { member, user } from "@/db/schema/auth";
import { parseAgentsOrigin } from "@/lib/agent-url";
import { ensureInstanceRow, planForUser } from "@/lib/instances";
import { onUserDeleted } from "@/lib/account-deletion";
import { setStripeForTests } from "@/lib/stripe/client";
import { syncSeats } from "@/lib/stripe/org-seats";
import { processStripeEvent } from "@/lib/stripe/webhook";
import { LABEL, TEAM_MOUNT, type SpecSettings } from "@/provisioner/spec";
import { syncUser, type SyncDeps } from "@/provisioner/sync";
import { teamVolumeName, writeTeamSkills } from "@/provisioner/team-skills";
import { BASE, Browser, FakeRuntime, firstUrl, installFakes, resetDb, signUpVerified, type Harness } from "./helpers";

/**
 * Organizations end to end through the real Better Auth handler, route handlers, Postgres and the
 * provisioner's sync (Docker and LiteLLM faked; the SSO identity provider is the mock IdP, over
 * real HTTP and DNS).
 */

const settings: SpecSettings = {
  image: "vixi/agent:test",
  network: "vixi-agents",
  memoryMb: 1024,
  cpus: 1,
  pidsLimit: 512,
  port: 9120,
  entrypoint: "websecure",
  sablierUrl: "http://sablier:10000",
  sessionDuration: "30m",
  baseUrl: BASE,
  agentsOrigin: parseAgentsOrigin("https://agents.vixi.test"),
  litellmUrl: "http://litellm:4000",
  trustedProxyCidr: "172.30.0.0/24",
  extraHosts: [],
};

let idp: MockIdp;
let h: Harness;
let runtime: FakeRuntime;
let deps: SyncDeps;

beforeAll(async () => {
  idp = await startMockIdp();
  // Read when the auth instance is first built (this file's first request).
  process.env.VIXI_SSO_TRUSTED_ORIGINS = idp.issuer;
  process.env.VIXI_DNS_RESOLVER = idp.dnsServer;
});
afterAll(async () => {
  await idp.close();
  delete process.env.VIXI_SSO_TRUSTED_ORIGINS;
  delete process.env.VIXI_DNS_RESOLVER;
});

beforeEach(async () => {
  await resetDb();
  h = installFakes();
  runtime = new FakeRuntime();
  deps = { db: getDb(), runtime, keys: h.keys, settings, planOverrides: {}, log: pino({ level: "silent" }) };
  idp.setIdentity(null);
});
afterEach(() => setStripeForTests(undefined));

async function json<T>(res: Response): Promise<T> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`not JSON (${res.status}): ${text.slice(0, 300)}`);
  }
}

async function createOrg(b: Browser, name = "Acme", slug = "acme"): Promise<string> {
  const res = await b.fetch("/api/auth/organization/create", { json: { name, slug } });
  expect(res.status).toBe(200);
  return (await json<{ id: string }>(res)).id;
}

async function invite(owner: Browser, orgId: string, email: string, role = "member"): Promise<string> {
  const res = await owner.fetch("/api/auth/organization/invite-member", { json: { organizationId: orgId, email, role } });
  expect(res.status).toBe(200);
  const mail = await h.mailer.waitFor(email, /invited you to/);
  const url = new URL(firstUrl(mail.text));
  expect(url.pathname).toMatch(/^\/invite\//);
  return decodeURIComponent(url.pathname.split("/").pop() as string);
}

async function team(): Promise<{ owner: Browser; ownerId: string; orgId: string; alice: Browser; aliceId: string }> {
  const { browser: owner, userId: ownerId } = await signUpVerified(h, "owner@acme.test", "Olivia Owner");
  const orgId = await createOrg(owner);
  const invitationId = await invite(owner, orgId, "alice@acme.test");
  const { browser: alice, userId: aliceId } = await signUpVerified(h, "alice@acme.test", "Alice Member");
  const accepted = await alice.fetch("/api/auth/organization/accept-invitation", { json: { invitationId } });
  expect(accepted.status).toBe(200);
  return { owner, ownerId, orgId, alice, aliceId };
}

async function actions(orgId: string): Promise<string[]> {
  const rows = await getDb().select({ action: auditEvent.action }).from(auditEvent).where(eq(auditEvent.orgId, orgId));
  return rows.map((r) => r.action);
}

describe("organizations", () => {
  it("create, invite, accept: membership, settings, audit, agent sync", async () => {
    const { owner, orgId, aliceId } = await team();
    const members = await getDb().select().from(member).where(eq(member.organizationId, orgId));
    expect(members.map((m) => m.role).sort()).toEqual(["member", "owner"]);
    expect((await getDb().select().from(orgSettings).where(eq(orgSettings.orgId, orgId))).length).toBe(1);
    // Joining re-converges the member's agent (policy and team skills).
    expect(h.jobs).toContainEqual({ userId: aliceId, reason: "org-joined" });
    expect(await actions(orgId)).toEqual(expect.arrayContaining(["org.created", "member.invited", "member.joined"]));

    // The audit log reads back through the admin API, newest first, with the actor.
    const res = await auditRoute(owner.request("/api/org/audit"));
    expect(res.status).toBe(200);
    const { events } = await json<{ events: { action: string; actor: { email: string } | null }[] }>(res);
    expect(events[0]?.action).toBe("member.joined");
    expect(events.find((e) => e.action === "member.invited")?.actor?.email).toBe("owner@acme.test");
  });

  it("one organization per account; invitations to someone in another team are refused", async () => {
    const { owner, alice } = await team();
    const second = await alice.fetch("/api/auth/organization/create", { json: { name: "Side", slug: "side" } });
    expect(second.status).toBeGreaterThanOrEqual(400);
    const { browser: other } = await signUpVerified(h, "boss@other.test");
    const otherOrg = await createOrg(other, "Other", "other");
    const res = await other.fetch("/api/auth/organization/invite-member", { json: { organizationId: otherOrg, email: "alice@acme.test", role: "member" } });
    expect(res.status).toBe(400);
    expect((await json<{ code: string }>(res)).code).toBe("ALREADY_IN_ORGANIZATION");
    expect(owner).toBeTruthy();
  });

  it("members read the policy; only admins change it, and the audit log is admin-only", async () => {
    const { owner, alice } = await team();
    expect((await getPolicyRoute(alice.request("/api/org/policy"))).status).toBe(200);
    const denied = await putPolicyRoute(alice.request("/api/org/policy", { method: "PUT", json: { allowedModels: [], approvalFloor: "", disabledToolsets: [] } }));
    expect(denied.status).toBe(403);
    expect((await auditRoute(alice.request("/api/org/audit"))).status).toBe(403);
    const bad = await putPolicyRoute(owner.request("/api/org/policy", { method: "PUT", json: { allowedModels: ["gpt-x"], approvalFloor: "", disabledToolsets: [] } }));
    expect(bad.status).toBe(400);
    const outsider = (await signUpVerified(h, "nobody@else.test")).browser;
    expect((await getPolicyRoute(outsider.request("/api/org/policy"))).status).toBe(404);

    // Promoted to admin, Alice can change it; the log names her.
    const aliceMember = (await getDb().select().from(member).where(eq(member.role, "member")))[0];
    const promoted = await owner.fetch("/api/auth/organization/update-member-role", {
      json: { organizationId: aliceMember?.organizationId, memberId: aliceMember?.id, role: "admin" },
    });
    expect(promoted.status).toBe(200);
    const allowed = await putPolicyRoute(alice.request("/api/org/policy", { method: "PUT", json: { allowedModels: [], approvalFloor: "smart", disabledToolsets: [] } }));
    expect(allowed.status).toBe(200);
    const changed = await getDb().select().from(auditEvent).where(eq(auditEvent.action, "member.role_changed"));
    expect(changed[0]?.data).toMatchObject({ role: "admin", memberEmail: "alice@acme.test" });
  });

  it("policy and team skills reach a member's agent: managed env, read-only mount, narrowed model key", async () => {
    const { owner, orgId, ownerId, aliceId } = await team();
    await ensureInstanceRow(aliceId, "free");
    // Before any policy: the agent is a member's, with the team mount and an empty policy.
    await syncUser(aliceId, deps);
    const before = runtime.containers.values().next().value;
    expect(before?.spec.hostConfig.binds).toContain(`${teamVolumeName(orgId)}:${TEAM_MOUNT}:ro`);

    h.jobs.length = 0;
    const put = await putPolicyRoute(
      owner.request("/api/org/policy", {
        method: "PUT",
        json: { allowedModels: ["claude-haiku-5-5"], approvalFloor: "manual", disabledToolsets: ["terminal", "browser"] },
      }),
    );
    expect(put.status).toBe(200);
    // Every member's agent is asked to converge.
    expect(h.jobs.map((j) => j.userId).sort()).toEqual([aliceId, ownerId].sort());

    const skill = await createSkillRoute(
      owner.request("/api/org/skills", {
        method: "POST",
        json: { name: "expense-reports", description: "How Acme files expense reports and who approves them.", body: "1. Use the Ramp form.\n2. Ask Finance." },
      }),
    );
    expect(skill.status).toBe(201);
    expect(h.teamSkillJobs).toContainEqual({ orgId });
    const listed = await json<{ skills: { name: string }[] }>(await listSkillsRoute(owner.request("/api/org/skills")));
    expect(listed.skills.map((s) => s.name)).toEqual(["expense-reports"]);

    const r = await syncUser(aliceId, deps);
    expect(r.action).toBe("converged");
    const c = [...runtime.containers.values()][0];
    if (!c) throw new Error("no container");
    const policy = JSON.parse(c.spec.env.VIXI_ORG_POLICY ?? "null");
    expect(policy).toEqual({ org: "Acme", approvalFloor: "manual", disabledToolsets: ["browser", "terminal"], skillsDir: `${TEAM_MOUNT}/skills` });
    expect(c.labels[LABEL.policyHash]).not.toBe(before?.labels[LABEL.policyHash]);
    // Model policy is enforced by the key itself, not only the agent's config.
    expect(c.spec.env.VIXI_MODELS).toBe("claude-haiku-5-5");
    expect([...h.keys.keys.values()].find((k) => k.alias.includes(aliceId))?.models).toEqual(["claude-haiku-5-5"]);

    // The team volume was written before the agent mounts it: the skill as SKILL.md.
    const write = runtime.oneShots.findLast((o) => o.binds.includes(`${teamVolumeName(orgId)}:/team`));
    expect(write?.files?.map((f) => f.path)).toEqual(["skills/expense-reports/SKILL.md"]);
    expect(write?.files?.[0]?.content).toMatch(/^---\nname: expense-reports\ndescription: "How Acme files expense reports/);
    expect(write?.user).toBe("0:0");
    expect(write?.network).toBe("none");
    // A second write with nothing new is a no-op.
    expect(await writeTeamSkills(orgId, { db: getDb(), runtime, image: "img", log: pino({ level: "silent" }) })).toBe("current");

    expect(await actions(orgId)).toEqual(expect.arrayContaining(["policy.updated", "team_skill.created", "agent.policy_applied"]));
    const applied = await getDb()
      .select()
      .from(auditEvent)
      .where(and(eq(auditEvent.orgId, orgId), eq(auditEvent.action, "agent.policy_applied")));
    expect(applied.at(-1)?.data).toMatchObject({ member: aliceId, memberEmail: "alice@acme.test" });

    // Deleting the skill bumps the revision; the next write removes it.
    const id = (await json<{ skills: { id: string }[] }>(await listSkillsRoute(owner.request("/api/org/skills")))).skills[0]?.id as string;
    expect((await deleteSkillRoute(owner.request(`/api/org/skills/${id}`, { method: "DELETE" }), { params: Promise.resolve({ id }) })).status).toBe(204);
    expect(await writeTeamSkills(orgId, { db: getDb(), runtime, image: "img", log: pino({ level: "silent" }) })).toBe("written");
    expect(runtime.oneShots.at(-1)?.files).toEqual([]);
  });

  it("a sleeping agent is recreated with the new policy but stays asleep", async () => {
    const { owner, aliceId } = await team();
    const { row } = await ensureInstanceRow(aliceId, "free");
    await syncUser(aliceId, deps);
    const c = runtime.containers.get(row.containerName);
    if (!c) throw new Error("no container");
    c.state = "stopped";
    await getDb().update(instance).set({ status: "sleeping" }).where(eq(instance.id, row.id));
    await putPolicyRoute(owner.request("/api/org/policy", { method: "PUT", json: { allowedModels: [], approvalFloor: "smart", disabledToolsets: [] } }));
    runtime.log.length = 0;
    const r = await syncUser(aliceId, deps);
    expect(r).toMatchObject({ recreated: true, started: false });
    expect(runtime.containers.get(row.containerName)?.state).toBe("stopped");
    expect(JSON.parse(runtime.containers.get(row.containerName)?.spec.env.VIXI_ORG_POLICY ?? "{}").approvalFloor).toBe("smart");
  });

  it("leaving drops the policy and mount from the member's agent", async () => {
    const { alice, orgId, aliceId } = await team();
    await ensureInstanceRow(aliceId, "free");
    await syncUser(aliceId, deps);
    h.jobs.length = 0;
    const left = await alice.fetch("/api/auth/organization/leave", { json: { organizationId: orgId } });
    expect(left.status).toBe(200);
    expect(h.jobs).toContainEqual({ userId: aliceId, reason: "org-left" });
    await syncUser(aliceId, deps);
    const c = [...runtime.containers.values()][0];
    expect(c?.spec.env.VIXI_ORG_POLICY).toBeUndefined();
    expect(c?.spec.hostConfig.binds.some((b) => b.includes(TEAM_MOUNT))).toBe(false);
    expect(await actions(orgId)).toContain("member.left");
  });

  it("deleting the organization re-converges every member and removes its skills volume", async () => {
    const { owner, orgId, ownerId, aliceId } = await team();
    h.jobs.length = 0;
    const del = await owner.fetch("/api/auth/organization/delete", { json: { organizationId: orgId } });
    expect(del.status).toBe(200);
    expect(h.jobs.map((j) => j.userId).sort()).toEqual([aliceId, ownerId].sort());
    expect(h.teamSkillJobs).toContainEqual({ orgId });
    expect(await writeTeamSkills(orgId, { db: getDb(), runtime, image: "img", log: pino({ level: "silent" }) })).toBe("removed");
    expect(runtime.log).toContain(`volume:remove:${teamVolumeName(orgId)}`);
    expect(await actions(orgId)).toContain("org.deleted");
  });

  it("deleting an account: the last owner must hand over; a member just leaves", async () => {
    const { ownerId, orgId, aliceId } = await team();
    await expect(onUserDeleted(ownerId)).rejects.toMatchObject({ body: { code: "LAST_OWNER" } });
    await onUserDeleted(aliceId);
    expect((await getDb().select().from(member).where(eq(member.organizationId, orgId))).map((m) => m.userId)).toEqual([ownerId]);
  });
});

/** A subscription event for the Team test subscription (the handler re-fetches the state). */
const teamEvent = (id: string) =>
  ({ id, object: "event", type: "customer.subscription.updated", created: 2, data: { object: { id: "sub_team", object: "subscription", customer: "cus_org" } } }) as unknown as Stripe.Event;

describe("Team plan seats", () => {
  it("a Team subscription from Stripe's webhook gives every member the Team plan", async () => {
    const { orgId, ownerId, aliceId } = await team();
    await getDb().insert(orgBillingCustomer).values({ orgId, stripeCustomerId: "cus_org" });
    let status = "active";
    const stripe = {
      subscriptions: {
        retrieve: async (id: string) => ({
          id,
          object: "subscription",
          customer: "cus_org",
          status,
          cancel_at_period_end: false,
          cancel_at: null,
          trial_end: null,
          items: {
            data: [
              {
                id: "si_team",
                quantity: 2,
                current_period_end: 1_900_000_000,
                price: { id: "price_team", lookup_key: "vixi_team_monthly", unit_amount: 3499, currency: "cad", recurring: { interval: "month" } },
              },
            ],
          },
        }),
      },
    } as unknown as Stripe;
    h.jobs.length = 0;
    expect(await processStripeEvent(teamEvent("evt_team_1"), { stripe })).toBe("processed");
    expect(await planForUser(aliceId)).toBe("team");
    expect(await planForUser(ownerId)).toBe("team");
    expect(h.jobs.map((j) => j.userId).sort()).toEqual([aliceId, ownerId].sort());
    const [row] = await getDb().select().from(orgSubscription).where(eq(orgSubscription.id, "sub_team"));
    expect(row).toMatchObject({ orgId, seats: 2, itemId: "si_team", status: "active" });
    expect(await actions(orgId)).toContain("billing.team_subscription");

    status = "canceled";
    await processStripeEvent(teamEvent("evt_team_2"), { stripe });
    expect(await planForUser(aliceId)).toBe("free");
  });

  it("the Team plan covers every member and seats follow the member count", async () => {
    const { owner, orgId, ownerId, aliceId } = await team();
    const updates: { id: string; quantity: number }[] = [];
    setStripeForTests({
      subscriptions: {
        update: async (_id: string, params: { items: { id: string; quantity: number }[] }) => {
          updates.push(params.items[0] as { id: string; quantity: number });
          return {};
        },
      },
    } as unknown as Stripe);
    await getDb().insert(orgBillingCustomer).values({ orgId, stripeCustomerId: "cus_org" });
    await getDb().insert(orgSubscription).values({
      id: "sub_team",
      orgId,
      stripeCustomerId: "cus_org",
      itemId: "si_1",
      interval: "month",
      status: "active",
      priceId: "price_team",
      seats: 1,
      stripeEventCreated: 1,
    });
    expect(await planForUser(aliceId)).toBe("team");
    expect(await planForUser(ownerId)).toBe("team");
    await syncSeats(orgId);
    expect(updates).toEqual([{ id: "si_1", quantity: 2 }]);

    // A third member joins: one more seat.
    const inv = await invite(owner, orgId, "bob@acme.test");
    const { browser: bob, userId: bobId } = await signUpVerified(h, "bob@acme.test");
    expect((await bob.fetch("/api/auth/organization/accept-invitation", { json: { invitationId: inv } })).status).toBe(200);
    expect(updates.at(-1)).toEqual({ id: "si_1", quantity: 3 });
    expect(await planForUser(bobId)).toBe("team");
    expect(await actions(orgId)).toContain("billing.seats");

    // Removed: back to two, and Bob is back on his own plan.
    const bobMember = (await getDb().select().from(member).where(eq(member.userId, bobId)))[0];
    const removed = await owner.fetch("/api/auth/organization/remove-member", { json: { organizationId: orgId, memberIdOrEmail: bobMember?.id } });
    expect(removed.status).toBe(200);
    expect(updates.at(-1)).toEqual({ id: "si_1", quantity: 2 });
    expect(await planForUser(bobId)).toBe("free");
    // An organization with a live Team plan can't be deleted out from under it.
    const del = await owner.fetch("/api/auth/organization/delete", { json: { organizationId: orgId } });
    expect(del.status).toBe(400);
  });
});

async function registerProvider(owner: Browser, orgId: string, domain = "acme.test") {
  const res = await owner.fetch("/api/auth/sso/register", {
    json: {
      providerId: "acme-test",
      organizationId: orgId,
      domain,
      issuer: idp.issuer,
      oidcConfig: { clientId: idp.clientId, clientSecret: idp.clientSecret, pkce: true, scopes: ["openid", "email", "profile"] },
    },
  });
  expect(res.status).toBe(200);
  return json<{ providerId: string; domainVerificationToken: string; redirectURI: string }>(res);
}

/** The browser side of an SP-initiated sign-in: Vixi → IdP → Vixi callback. */
async function ssoSignIn(email: string): Promise<{ browser: Browser; callback: Response }> {
  const browser = new Browser();
  const start = await browser.fetch("/api/auth/sign-in/sso", { json: { email, callbackURL: "/" } });
  expect(start.status).toBe(200);
  const { url } = await json<{ url: string }>(start);
  expect(url.startsWith(idp.issuer)).toBe(true);
  const atIdp = await fetch(url, { redirect: "manual" });
  expect(atIdp.status).toBe(302);
  const back = new URL(atIdp.headers.get("location") as string);
  expect(back.origin).toBe(new URL(BASE).origin);
  const callback = await browser.fetch(back.pathname + back.search);
  return { browser, callback };
}

describe("single sign-on (OIDC, mock IdP)", () => {
  it("register, verify the domain over DNS, sign in: joins the team, verified email, audited", async () => {
    const { owner, orgId } = await team();
    const reg = await registerProvider(owner, orgId);
    expect(reg.redirectURI).toBe(`${BASE}/api/auth/sso/callback/acme-test`);

    // Unverified: sign-in through it is refused.
    idp.setIdentity({ email: "carol@acme.test", name: "Carol SSO" });
    const early = await new Browser().fetch("/api/auth/sign-in/sso", { json: { email: "carol@acme.test", callbackURL: "/" } });
    expect(early.status).toBeGreaterThanOrEqual(400);
    expect((await getDb().select().from(user).where(eq(user.email, "carol@acme.test"))).length).toBe(0);

    // Wrong TXT value: still unverified.
    idp.setTxt("_vixi-sso-acme-test.acme.test", "not-the-token");
    const wrong = await owner.fetch("/api/auth/sso/verify-domain", { json: { providerId: "acme-test" } });
    expect(wrong.status).toBe(502);
    idp.setTxt("_vixi-sso-acme-test.acme.test", reg.domainVerificationToken);
    const ok = await owner.fetch("/api/auth/sso/verify-domain", { json: { providerId: "acme-test" } });
    expect(ok.status).toBe(204);

    const { browser, callback } = await ssoSignIn("carol@acme.test");
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/");
    const session = await json<{ user: { id: string; email: string; emailVerified: boolean } }>(await browser.fetch("/api/auth/get-session"));
    expect(session.user).toMatchObject({ email: "carol@acme.test", emailVerified: true });
    const m = (await getDb().select().from(member).where(eq(member.userId, session.user.id)))[0];
    expect(m).toMatchObject({ organizationId: orgId, role: "member" });
    expect(h.jobs).toContainEqual({ userId: session.user.id, reason: "org-joined" });

    const rows = await getDb().select().from(auditEvent).where(eq(auditEvent.orgId, orgId));
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(["sso.provider_registered", "sso.domain_verified", "member.joined", "auth.sign_in"]));
    expect(rows.find((r) => r.action === "auth.sign_in" && r.userId === session.user.id)?.data).toMatchObject({ method: "sso" });

    // Signing in again: no second membership, one more sign-in entry.
    const again = await ssoSignIn("carol@acme.test");
    expect(again.callback.status).toBe(302);
    expect((await getDb().select().from(member).where(eq(member.userId, session.user.id))).length).toBe(1);
    const signIns = (await getDb().select().from(auditEvent).where(and(eq(auditEvent.orgId, orgId), eq(auditEvent.userId, session.user.id)))).filter(
      (r) => r.action === "auth.sign_in",
    );
    expect(signIns.length).toBe(2);
  });

  it("only an organization's admins register providers, and only for their organization", async () => {
    const { alice, orgId } = await team();
    const asMember = await alice.fetch("/api/auth/sso/register", {
      json: { providerId: "x", organizationId: orgId, domain: "acme.test", issuer: idp.issuer, oidcConfig: { clientId: "a", clientSecret: "b" } },
    });
    expect(asMember.status).toBeGreaterThanOrEqual(400);
    const { browser: other } = await signUpVerified(h, "boss@other.test");
    const noOrg = await other.fetch("/api/auth/sso/register", {
      json: { providerId: "y", domain: "other.test", issuer: idp.issuer, oidcConfig: { clientId: "a", clientSecret: "b" } },
    });
    expect(noOrg.status).toBeGreaterThanOrEqual(400);
  });
});
