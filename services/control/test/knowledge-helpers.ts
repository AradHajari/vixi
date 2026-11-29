// Shared setup for the knowledge suites: an app with the deterministic FakeEmbedder + FakeLlm, an org, people with
// roles and groups (direct DB setup, fast), AI teammates with instances, uploads and Drive sources.
import type { OrgCurrent, Role } from "@hermes/protocol";
import { and, eq } from "drizzle-orm";
import { expect } from "vitest";
import { groupMembers, groups, memberships, orgConnections, orgDomains, orgs, users } from "../src/db/schema";
import { createAgentUser, ensurePersonalSpace } from "../src/lib/org";
import { FakeEmbedder, FakeLlm, type KnowledgeDeps } from "../src/services/knowledge";
import { instanceToken, instHeaders, makeApp, MutableClock, signup, type TestApp } from "./helpers";

export type Who = Awaited<ReturnType<typeof signup>> & { id: string };

export async function kApp(o: { llm?: FakeLlm; knowledge?: Partial<KnowledgeDeps>; clock?: MutableClock } = {}) {
  const llm = o.llm ?? new FakeLlm();
  const embedder = new FakeEmbedder();
  const t = await makeApp({
    clock: o.clock ?? new MutableClock(Date.now()), env: { MAX_AWAKE_INSTANCES: "1000", KNOWLEDGE_RATE_LIMIT_MAX: "100000" },
    knowledge: { embedder, llm, token: async () => "test-token", ...o.knowledge },
  });
  return { t, llm, embedder };
}

export const call = (t: TestApp, who: { headers: Record<string, string> }, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: unknown) =>
  t.app.inject({ method, url, headers: who.headers, ...(payload !== undefined ? { payload: payload as object } : {}) });
export const icall = (t: TestApp, token: string, method: "GET" | "POST", url: string, payload?: unknown) =>
  t.app.inject({ method, url, headers: instHeaders(token), ...(payload !== undefined ? { payload: payload as object } : {}) });

export async function setupOrg(t: TestApp, opts: { email?: string; name?: string; domain?: string } = {}) {
  const owner = await signup(t, { email: opts.email ?? "olivia@acme.test" });
  const res = await call(t, owner, "POST", "/v1/orgs", { name: opts.name ?? "Acme", domain: opts.domain ?? "acme.test" });
  expect(res.statusCode, res.body).toBe(201);
  const org = res.json() as OrgCurrent;
  await t.ctx.db.update(orgDomains).set({ verifiedAt: new Date() }).where(eq(orgDomains.orgId, org.org.id));
  await t.ctx.db.update(orgs).set({ plan: "business" }).where(eq(orgs.id, org.org.id)); // more than 3 teammates, DLP, SSO
  await t.ctx.db.update(users).set({ name: owner.email.split("@")[0]!.replace(/^./, (c) => c.toUpperCase()) }).where(eq(users.id, owner.auth.user.id));
  return { owner: { ...owner, id: owner.auth.user.id } as Who, org, orgId: org.org.id };
}

export async function addPerson(t: TestApp, orgId: string, email: string, role: Role = "member"): Promise<Who> {
  const who = await signup(t, { email });
  const id = who.auth.user.id;
  // (Verified-domain sign-ups may already have auto-joined.)
  await t.ctx.db.insert(memberships).values({ orgId, userId: id, role, status: "active" })
    .onConflictDoUpdate({ target: [memberships.orgId, memberships.userId], set: { role, status: "active" } });
  await t.ctx.db.update(users).set({ orgId, name: email.split("@")[0]!.replace(/^./, (c) => c.toUpperCase()) }).where(eq(users.id, id));
  await ensurePersonalSpace(t.ctx.db, orgId, { id, name: email.split("@")[0]! });
  return { ...who, id };
}

export async function addAgent(t: TestApp, orgId: string, name: string) {
  const u = await createAgentUser(t.ctx.db, orgId, name);
  await t.ctx.orchestrator.provision(u.id);
  await t.ctx.orchestrator.idle();
  return { id: u.id, email: u.email, token: instanceToken(t, u.id) };
}

export async function addGroup(t: TestApp, orgId: string, name: string, userIds: string[], externalId?: string) {
  const [g] = await t.ctx.db.insert(groups).values({ orgId, name, externalId: externalId ?? null }).returning();
  if (userIds.length) await t.ctx.db.insert(groupMembers).values(userIds.map((userId) => ({ groupId: g!.id, userId })));
  return g!.id;
}
export async function removeFromGroup(t: TestApp, groupId: string, userId: string) {
  await t.ctx.db.delete(groupMembers).where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
}

export async function createSpace(t: TestApp, who: Who, body: Record<string, unknown>) {
  const res = await call(t, who, "POST", "/v1/spaces", body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; name: string; kind: string };
}

export async function upload(t: TestApp, who: Who, spaceId: string, name: string, content: string | Uint8Array, extra: Record<string, unknown> = {}) {
  const res = await call(t, who, "POST", `/v1/spaces/${spaceId}/files`, {
    name, contentBase64: Buffer.from(typeof content === "string" ? Buffer.from(content, "utf8") : content).toString("base64"), ...extra,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { document: { id: string; indexed: boolean }; sourceId: string };
}

/** A Drive org connection (token comes from the test token override) and a source on it. */
export async function driveSource(t: TestApp, admin: Who, orgId: string, spaceId: string, config: Record<string, unknown>) {
  const [c] = await t.ctx.db.insert(orgConnections).values({ orgId, provider: "google", installedBy: admin.id, status: "active" }).returning();
  const res = await call(t, admin, "POST", `/v1/spaces/${spaceId}/sources`, { provider: "drive", connectionRef: `org:${c!.id}`, config });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; status: string };
}

export const personalToken = (t: TestApp, who: Who) => instanceToken(t, who.id);
