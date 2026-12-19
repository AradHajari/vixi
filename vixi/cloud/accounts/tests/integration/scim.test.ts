import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { GET as getScim, POST as postScim } from "@/app/api/org/scim/route";
import { getDb } from "@/db";
import { auditEvent } from "@/db/schema/app";
import { member, session, ssoProvider, user } from "@/db/schema/auth";
import { getAuth } from "@/lib/auth";
import { BASE, Browser, installFakes, resetDb, signUpVerified, type Harness } from "./helpers";

/**
 * Directory sync (SCIM 2.0) end to end: the organization page's connection API, then an identity
 * provider's requests through the real Better Auth handler and its SCIM plugin, against Postgres.
 */

let h: Harness;

beforeEach(async () => {
  await resetDb();
  h = installFakes();
});

const SCIM = "/api/auth/scim/v2";

async function body<T>(res: Response): Promise<T> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`not JSON (${res.status}): ${text.slice(0, 300)}`);
  }
}

/** An identity provider calling the SCIM endpoint with its bearer token. */
function idp(token: string) {
  return async (method: string, path: string, json?: unknown): Promise<Response> => {
    const headers = new Headers({ authorization: `Bearer ${token}` });
    if (json !== undefined) headers.set("content-type", "application/scim+json");
    return getAuth().handler(new Request(new URL(`${SCIM}${path}`, BASE), { method, headers, body: json === undefined ? undefined : JSON.stringify(json) }));
  };
}

function scimUser(email: string, opts: { active?: boolean; externalId?: string } = {}) {
  const [given = "Pat", family = "Doe"] = (email.split("@")[0] ?? "").split(".");
  return {
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
    userName: email,
    externalId: opts.externalId ?? `ext-${email}`,
    name: { givenName: given, familyName: family },
    emails: [{ value: email, primary: true, type: "work" }],
    active: opts.active ?? true,
  };
}

async function org(name = "Acme", slug = "acme"): Promise<{ owner: Browser; ownerId: string; orgId: string }> {
  const { browser: owner, userId: ownerId } = await signUpVerified(h, `owner@${slug}.test`, "Olivia Owner");
  const res = await owner.fetch("/api/auth/organization/create", { json: { name, slug } });
  expect(res.status).toBe(200);
  return { owner, ownerId, orgId: (await body<{ id: string }>(res)).id };
}

async function connect(owner: Browser): Promise<string> {
  const res = await postScim(owner.request("/api/org/scim", { json: { action: "connect" } }));
  expect(res.status).toBe(200);
  const out = await body<{ token: string; status: { baseUrl: string; connection: { status: string } } }>(res);
  expect(out.status.baseUrl).toBe(`${BASE}${SCIM}`);
  expect(out.status.connection.status).toBe("active");
  return out.token;
}

async function membership(userId: string) {
  return (await getDb().select().from(member).where(eq(member.userId, userId)))[0] ?? null;
}

async function idOf(email: string): Promise<string> {
  const row = (await getDb().select({ id: user.id }).from(user).where(eq(user.email, email)))[0];
  if (!row) throw new Error(`no account for ${email}`);
  return row.id;
}

async function scimEvents(orgId: string) {
  const rows = await getDb().select().from(auditEvent).where(eq(auditEvent.orgId, orgId));
  return rows.filter((r) => (r.data as { via?: string }).via === "scim" || r.action.startsWith("scim.")).map((r) => r.action);
}

describe("SCIM directory sync", () => {
  it("only owners and admins manage the connection", async () => {
    const { owner, orgId } = await org();
    expect((await getScim(owner.request("/api/org/scim"))).status).toBe(200);
    const { browser: bob, userId: bobId } = await signUpVerified(h, "bob@acme.test");
    await getDb().insert(member).values({ id: crypto.randomUUID(), organizationId: orgId, userId: bobId, role: "member", createdAt: new Date() });
    expect((await getScim(bob.request("/api/org/scim"))).status).toBe(403);
    expect((await postScim(bob.request("/api/org/scim", { json: { action: "connect" } }))).status).toBe(403);
    // One connection per organization.
    await connect(owner);
    expect((await postScim(owner.request("/api/org/scim", { json: { action: "connect" } }))).status).toBe(409);
  });

  it("provisions, updates and deprovisions a member", async () => {
    const { owner, orgId } = await org();
    const call = idp(await connect(owner));

    expect((await call("GET", "/ServiceProviderConfig")).status).toBe(200);
    const created = await call("POST", "/Users", scimUser("carol.jones@acme.test"));
    expect(created.status).toBe(201);
    const scimId = (await body<{ id: string }>(created)).id;

    const carolId = await idOf("carol.jones@acme.test");
    expect((await membership(carolId))?.organizationId).toBe(orgId);
    expect((await membership(carolId))?.role).toBe("member");
    expect(h.jobs).toContainEqual({ userId: carolId, reason: "org-joined" });

    // The IdP finds them by userName, as Okta and Entra do before every change.
    const found = await body<{ totalResults: number; Resources: { id: string }[] }>(
      await call("GET", `/Users?filter=${encodeURIComponent('userName eq "carol.jones@acme.test"')}`),
    );
    expect(found.totalResults).toBe(1);
    expect(found.Resources[0]?.id).toBe(scimId);

    // Signed in somewhere; deactivation signs them out and removes the membership.
    await getDb().insert(session).values({ id: crypto.randomUUID(), token: crypto.randomUUID(), userId: carolId, expiresAt: new Date(Date.now() + 3600_000), createdAt: new Date(), updatedAt: new Date() });
    const patched = await call("PATCH", `/Users/${scimId}`, {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: [{ op: "replace", value: { active: false } }],
    });
    expect(patched.status).toBe(200);
    expect(await membership(carolId)).toBeNull();
    expect(await getDb().select().from(session).where(eq(session.userId, carolId))).toHaveLength(0);
    expect(h.jobs).toContainEqual({ userId: carolId, reason: "org-left" });

    // Reactivated, then deleted.
    await call("PATCH", `/Users/${scimId}`, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "replace", path: "active", value: true }] });
    expect((await membership(carolId))?.organizationId).toBe(orgId);
    expect((await call("DELETE", `/Users/${scimId}`)).status).toBe(204);
    expect(await membership(carolId)).toBeNull();

    expect(await scimEvents(orgId)).toEqual(expect.arrayContaining(["scim.connected", "member.joined", "member.removed"]));
  });

  it("keeps the one-organization rule and never takes over an account by email", async () => {
    const { owner, orgId, ownerId } = await org();
    const call = idp(await connect(owner));

    // Someone already in another organization.
    const other = await org("Other", "other");
    const taken = await call("POST", "/Users", scimUser("owner@other.test"));
    expect(taken.status).toBe(409);
    expect((await body<{ detail: string }>(taken)).detail).toMatch(/another organization/);
    expect((await membership(other.ownerId))?.organizationId).toBe(other.orgId);

    // An existing account whose domain the organization has not proved it owns.
    const { userId: daveId } = await signUpVerified(h, "dave@acme.test");
    const existing = await call("POST", "/Users", scimUser("dave@acme.test"));
    expect(existing.status).toBe(409);
    expect((await body<{ detail: string }>(existing)).detail).toMatch(/already uses this email/);
    expect(await membership(daveId)).toBeNull();

    // Once acme.test is a verified SSO domain, the verified account is linked, not duplicated.
    await getDb().insert(ssoProvider).values({ id: crypto.randomUUID(), issuer: "https://idp.acme.test", providerId: "acme-sso", organizationId: orgId, userId: ownerId, domain: "acme.test", domainVerified: true });
    expect((await call("POST", "/Users", scimUser("dave@acme.test", { externalId: "ext-dave-2" }))).status).toBe(201);
    expect((await membership(daveId))?.organizationId).toBe(orgId);
    expect((await getDb().select().from(user).where(eq(user.email, "dave@acme.test"))).length).toBe(1);
  });

  it("never removes an owner", async () => {
    const { owner, orgId, ownerId } = await org();
    const call = idp(await connect(owner));
    const res = await call("POST", "/Users", scimUser("owner@acme.test"));
    expect(res.status).toBe(201);
    const scimId = (await body<{ id: string }>(res)).id;
    await call("PATCH", `/Users/${scimId}`, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "replace", value: { active: false } }] });
    expect((await membership(ownerId))?.role).toBe("owner");
    expect((await membership(ownerId))?.organizationId).toBe(orgId);
  });

  it("rotates and revokes tokens, and disconnecting removes the people it manages", async () => {
    const { owner, orgId, ownerId } = await org();
    const first = await connect(owner);
    expect((await idp(first)("POST", "/Users", scimUser("erin@acme.test"))).status).toBe(201);
    const erinId = await idOf("erin@acme.test");

    const rotated = await body<{ token: string; status: { credentials: { credentialId: string; status: string }[] } }>(
      await postScim(owner.request("/api/org/scim", { json: { action: "rotate" } })),
    );
    expect(rotated.status.credentials.filter((c) => c.status === "active")).toHaveLength(2);
    expect((await idp(rotated.token)("GET", "/Users")).status).toBe(200);
    expect((await idp(first)("GET", "/Users")).status).toBe(200); // the old one until revoked

    // Newest first: the second active credential is the first token.
    const old = rotated.status.credentials.filter((c) => c.status === "active")[1];
    const revoked = await postScim(owner.request("/api/org/scim", { json: { action: "revoke", credentialId: old?.credentialId } }));
    expect(revoked.status).toBe(200);
    expect((await idp(first)("GET", "/Users")).status).toBe(401);
    expect((await idp(rotated.token)("GET", "/Users")).status).toBe(200);

    const off = await postScim(owner.request("/api/org/scim", { json: { action: "disconnect" } }));
    expect(off.status).toBe(200);
    expect((await body<{ status: { connection: unknown } }>(off)).status.connection).toBeNull();
    expect(await membership(erinId)).toBeNull();
    expect((await membership(ownerId))?.organizationId).toBe(orgId);
    expect((await idp(rotated.token)("GET", "/Users")).status).toBe(401);
    expect(await scimEvents(orgId)).toEqual(expect.arrayContaining(["scim.token_rotated", "scim.token_revoked", "scim.disconnected"]));
  });

  it("a provisioned person can sign in by email code", async () => {
    const { owner } = await org();
    await idp(await connect(owner))("POST", "/Users", scimUser("fay@acme.test"));
    const browser = new Browser();
    const sent = await browser.fetch("/api/auth/email-otp/send-verification-otp", { json: { email: "fay@acme.test", type: "sign-in" } });
    expect(sent.status).toBe(200);
    const mail = await h.mailer.waitFor("fay@acme.test", /code|sign/i);
    const otp = /\b(\d{6})\b/.exec(mail.text)?.[1];
    expect(otp).toBeTruthy();
    const signedIn = await browser.fetch("/api/auth/sign-in/email-otp", { json: { email: "fay@acme.test", otp } });
    expect(signedIn.status).toBe(200);
  });
});
