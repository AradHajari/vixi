// Shared setup for the Vixi AI for Work E2 tests: an org with people in given roles, teammates, instance tokens, and a
// fake edge that accepts task deliveries.
import type { AgentDto, OrgCurrent, Role } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import { memberships, orgs, users } from "../src/db/schema";
import { ensurePersonalSpace } from "../src/lib/org";
import { instHeaders, instanceToken, json, signup, type FakeFetch, type TestApp } from "./helpers";

export type Person = Awaited<ReturnType<typeof signup>> & { id: string };

export async function makeOrg(t: TestApp, name = "Acme") {
  const owner = await signup(t, { email: `owner-${Math.random().toString(36).slice(2, 8)}@acme.test` });
  const res = await t.app.inject({ method: "POST", url: "/v1/orgs", headers: owner.headers, payload: { name } });
  if (res.statusCode !== 201) throw new Error(`org create ${res.statusCode} ${res.body}`);
  const org = res.json() as OrgCurrent;
  // Work features (SSO, DLP, audit export, more than 3 teammates) start at Business.
  await t.ctx.db.update(orgs).set({ plan: "business" }).where(eq(orgs.id, org.org.id));
  org.org.plan = "business";
  return { org, owner: { ...owner, id: owner.auth.user.id } as Person };
}

/** A signed-up person added straight into the org with `role` (bypasses invites/seats). */
export async function addMember(t: TestApp, orgId: string, role: Role, email?: string): Promise<Person> {
  const p = await signup(t, { email: email ?? `${role}-${Math.random().toString(36).slice(2, 8)}@acme.test` });
  await t.ctx.db.insert(memberships).values({ orgId, userId: p.auth.user.id, role, status: "active" });
  await t.ctx.db.update(users).set({ orgId }).where(eq(users.id, p.auth.user.id));
  await ensurePersonalSpace(t.ctx.db, orgId, p.auth.user);
  return { ...p, id: p.auth.user.id };
}

export async function createAgent(t: TestApp, by: Person, body: Record<string, unknown>): Promise<AgentDto> {
  const res = await t.app.inject({ method: "POST", url: "/v1/agents", headers: by.headers, payload: body });
  if (res.statusCode !== 201) throw new Error(`agent create ${res.statusCode} ${res.body}`);
  return res.json() as AgentDto;
}

/** Wakes the agent's instance on the fake driver and returns its Instance auth headers. */
export async function agentInstance(t: TestApp, agentId: string) {
  await t.ctx.orchestrator.wake(agentId, "test");
  return instHeaders(instanceToken(t, agentId));
}
export const personInstance = (t: TestApp, userId: string) => instHeaders(instanceToken(t, userId));

/**
 * Fake edge for task delivery: POST /u/api/sessions → {session:{id}}; POST …/chat/stream → an SSE stream that stays
 * open until `endStream(sessionId)` (or immediately when `autoEnd`). Records every call.
 */
export function fakeEdge(o: { autoEnd?: boolean; fail?: () => boolean } = {}) {
  const calls: Array<{ url: string; auth: string; body: unknown }> = [];
  const enders = new Map<string, () => void>();
  /** Session-create refusals, like Hermes' `400 invalid_title` (return null to let the create through). */
  const refuseCreate: Array<(body: { title?: string } | null) => { status: number; code: string; message?: string } | null> = [];
  let n = 0;
  /** What the next /work/ready probes answer, in order (then 200 ready): a status code, or "pending" = 200 with the org not applied yet. */
  const readyReplies: Array<number | "pending"> = [];
  let closed = false; // after endAll (teardown) every new stream ends at once, e.g. a workflow step's report nudge
  const handler: FakeFetch = async (url, init) => {
    const auth = String((init.headers as Record<string, string> | undefined)?.authorization ?? "");
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, auth, body });
    if (o.fail?.()) return json(503, { error: { code: "instance_unavailable" } });
    if (url.endsWith("/u/api/sessions")) {
      for (const r of refuseCreate) { const x = r(body); if (x) return json(x.status, { error: { code: x.code, message: x.message ?? x.code } }); }
      return json(201, { object: "session", session: { id: `s${++n}` } });
    }
    if (url.includes("/u/hermes-cloud/work/ready")) {
      const forced = readyReplies.shift(); // e.g. 404 = a daemon without the probe (the instance is stale), 503 = still booting
      if (forced === "pending") return json(200, { ok: true, inOrg: true, kind: "agent", rev: 1, applied: false });
      return forced ? json(forced, { error: { code: "not_found" } }) : json(200, { ok: true, inOrg: true, kind: "agent", rev: 1, applied: true });
    }
    if (url.endsWith("/u/api/sessions")) return json(201, { object: "session", session: { id: `s${++n}` } });
    const m = /\/u\/api\/sessions\/([^/]+)\/chat\/stream$/.exec(url);
    if (m) {
      const sid = decodeURIComponent(m[1]!);
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode("event: run.started\ndata: {}\n\n"));
          const end = () => { try { c.close(); } catch { /* closed */ } };
          if (o.autoEnd || closed) end(); else enders.set(sid, end);
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  return { handler, calls, refuseCreate, readyReplies, endStream: (sid: string) => enders.get(sid)?.(), endAll: () => { closed = true; for (const e of enders.values()) e(); } };
}

export const tokenSub = (bearer: string) => JSON.parse(Buffer.from(bearer.replace(/^Bearer /, "").split(".")[1]!, "base64url").toString()) as { sub: string; did: string; kind: string; org: string };

/** Polls `fn` until it returns a truthy value (background deliveries under load). */
export async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}
