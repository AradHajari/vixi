// Local control for web + mobile e2e (E3.9 smoke, E6.3 real-backend journey): the real app on a fresh database in the
// test Postgres + the test Redis, with only the parts that need outside services faked, the same way the vitest suite
// does it:
//   - FakeDriver (no Docker) and a fake edge: task deliveries go to a fake teammate instance (scripts/dev-fake-instance.ts)
//     that drives the real /internal policy, propose, approvals, mail/send and report endpoints like the python runtime;
//   - FakeEmbedder + FakeLlm (knowledge answers) and a fake workflow LLM that drafts a fixed webhook graph (no LiteLLM);
//   - FakeProcessor ("Stripe" in test mode: seat checkout + the fake confirm); the real shared blob store (fs driver);
//   - email: magic codes / invites / notices in a MemoryTransport, teammate mail in a MemoryMailSender;
//   - DNS TXT records for domain verification from an in-memory table;
//   - Google Drive (connectors + exposure scan) as the in-memory FakeDrive; a fake SIEM webhook receiver for audit exports.
// Never for production.
//
//   TEST_DATABASE_ADMIN_URL=postgres://postgres:test@localhost:55433/postgres TEST_REDIS_URL=redis://localhost:56380 \
//   DEV_FAKE_PORT=8790 DEV_FAKE_WEB=http://127.0.0.1:3170 pnpm --filter @hermes/control exec tsx scripts/dev-fake.ts
//
// A second port (DEV_FAKE_PORT + 1) serves test helpers the API has no route for (stand-ins for the outside world):
//   POST /agent-ask {agentId, tool?, args?}   the teammate asks for approval (policy evaluate), as its instance would
//   GET  /invite?email=                        the invite email (url with ?token=)
//   GET  /magic-code?email=                    the sign-in code that was "emailed"
//   GET  /notices?to=                          notice emails (approvals, access requests, digests)
//   POST /dns {domain, txt}                    publish a TXT record (domain verification)
//   GET  /mail                                 teammate mail sent through the mailbox path
//   POST /inbound-email {to, from, subject, text}   a signed inbound email webhook (generic provider) → teammate task
//   POST /connect {email, connection, account}      a person's OAuth connection (stand-in for the consent screen)
//   POST /drive/seed {owner, domain}           a Drive folder with overshared files → {folderUrl, files}
//   GET  /drive/file?id=                       a Drive file with its permissions now
//   GET  /sink                                 audit export deliveries received by the fake SIEM webhook
//   GET  /instance-events                      what the fake teammate instance did
//   GET  /pushes                               push notifications control sent
//   POST /evaluate-as {email, tool, args}      that person's own Vixi asks control's policy (their saved approval mode)
//   POST /remember-as {email, text, scope, teamId?}  that person's Vixi saves a memory
//   GET  /check?approval=&proposal=&email=     what control recorded (approval status + via, proposal, membership)
//   POST /finger                               touch the Android emulator's fingerprint sensor (mobile money approvals)
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";

// Own Redis key space (job locks, BullMQ queues, realtime channels): the test Redis is shared with other runs, and a
// shared prefix lets another process take this one's minutely job lock or its queue jobs. Set before control loads.
process.env.REDIS_CHANNEL_PREFIX ||= `devfake-${randomBytes(3).toString("hex")}`;
const { and, eq } = await import("drizzle-orm");
const { buildApp } = await import("../src/app");
const { accessRequests, agentTasks, approvals, audit, connections, memberships, users } = await import("../src/db/schema");
const { FakeDriver } = await import("../src/drivers/fake");
const { loadEnv } = await import("../src/env");
const { MemoryMailSender, setMailSender } = await import("../src/integrations/email");
const { signGeneric } = await import("../src/integrations/email/inbound");
const { setTxtResolver } = await import("../src/routes/orgs");
const { MemoryTransport } = await import("../src/services/email");
const { FakeEmbedder, FakeLlm } = await import("../src/services/knowledge");
const { setPushSender } = await import("../src/services/notify");
const { FakeProcessor } = await import("../src/services/processor");
const { setWorkflowDeps } = await import("../src/services/workflows/deps");
const { FakeDrive } = await import("../test/fake-drive");
const { fakeInstance } = await import("./dev-fake-instance");
type PushMessage = import("../src/services/notify").PushMessage;

const ADMIN = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://postgres:test@localhost:55433/postgres";
const port = Number(process.env.DEV_FAKE_PORT ?? 8790);
const host = process.env.DEV_FAKE_HOST ?? "127.0.0.1";
// The web origin (passkeys need a hostname, not an IP: use http://localhost:<port> for passkey flows).
const web = process.env.DEV_FAKE_WEB ?? "http://127.0.0.1:3170";
const INBOUND_SECRET = "dev-fake-inbound-secret-0123456789";
const SINK_URL = "https://siem.devfake.test/tavix-audit";
// DEV_FAKE_DB=devfake_<name>: a named database, created when missing and kept on stop (restarts keep seeded data).
const reuseDb = /^devfake_[a-z0-9]+$/.test(process.env.DEV_FAKE_DB ?? "") ? process.env.DEV_FAKE_DB! : null;
const dbName = reuseDb ?? `devfake_${randomBytes(4).toString("hex")}`;
const blobDir = join(tmpdir(), `${dbName}-blobs`);
const admin = postgres(ADMIN, { max: 1, onnotice: () => {} });
if (!reuseDb || !(await admin`select 1 from pg_database where datname = ${dbName}`).length) await admin.unsafe(`create database ${dbName}`);
await admin.end();

const env = loadEnv({
  ...process.env,
  DATABASE_URL: ADMIN.replace(/\/[^/]*$/, `/${dbName}`), REDIS_URL: process.env.TEST_REDIS_URL ?? "redis://localhost:56380",
  JWT_SECRET: "dev-fake-jwt-secret-0123456789abcdef0123456789", EDGE_SHARED_SECRET: "dev-fake-edge-secret-0123456789",
  VAULT_MASTER_KEY: Buffer.alloc(32, 9).toString("base64"), INSTANCE_DRIVER: "fake", PORT: String(port), HOST: host,
  HERMES_API_URL: process.env.DEV_FAKE_API_URL ?? `http://127.0.0.1:${port}`, HERMES_EDGE_URL: `http://127.0.0.1:${port + 2}`,
  // The shared blob store (services/blobs.ts) on the fs driver, in a per-run directory removed on stop.
  BLOB_DRIVER: "fs", BLOB_DIR: blobDir,
  HERMES_WEB_URL: web, CORS_ORIGINS: [...new Set([web, web.replace("localhost", "127.0.0.1"), web.replace("127.0.0.1", "localhost")])].join(","), WORK_MAIL_INBOUND_SECRET: INBOUND_SECRET,
  RATE_LIMIT_AUTH_MAX: "1000", KNOWLEDGE_RATE_LIMIT_MAX: "10000", MAX_AWAKE_INSTANCES: "1000", LOG_LEVEL: "warn",
});
const driver = new FakeDriver();
const email = new MemoryTransport();
const mail = new MemoryMailSender();
const drive = new FakeDrive();
const sink: Array<{ at: string; headers: Record<string, string>; body: unknown }> = [];
const pushes: PushMessage[] = [];
const txt = new Map<string, string[]>();
let appRef: Awaited<ReturnType<typeof buildApp>>["app"] | null = null;
const instance = fakeInstance({ app: () => appRef!, driver, log: process.env.DEV_FAKE_VERBOSE ? (m) => console.log(m) : undefined });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
// Outbound HTTP from control: the edge (task deliveries → the fake instance), Google APIs (FakeDrive), the SIEM sink.
const fakeFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = String(input);
  if (url.endsWith("/u/api/sessions")) return json(201, { object: "session", session: { id: `s${randomBytes(4).toString("hex")}` } });
  if (/\/u\/api\/sessions\/[^/]+\/chat\/stream$/.test(url)) return instance.chatStream(url, init);
  if (url.startsWith("https://www.googleapis.com/")) return drive.fetch(input, init);
  if (url.startsWith(SINK_URL)) {
    const headers = Object.fromEntries(Object.entries((init.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    sink.push({ at: new Date().toISOString(), headers, body: JSON.parse(String(init.body ?? "null")) });
    return json(200, { ok: true });
  }
  if (url.startsWith("https://exp.host/")) return json(200, { data: [] });
  return fetch(input, init);
}) as typeof fetch;

// Workflow drafting: what Claude would return for "when a webhook arrives, answer the question from company knowledge,
// have the teammate write it up, and email the owner".
const workflowLlm = {
  async complete(req: { messages: Array<{ content: string }> }) {
    const ask = req.messages[0]?.content ?? "";
    const agentStep = /teammate|penny/i.test(ask);
    const nodes = [
      { id: "trigger", type: "trigger", config: { kind: "webhook" }, next: ["answer"] },
      { id: "answer", type: "fetch", config: { source: "knowledge.answer", question: "{{trigger.question}}" }, next: [agentStep ? "write_up" : "notify_owner"] },
      ...(agentStep ? [{ id: "write_up", type: "agent", config: { instructions: "Write a two-line summary of {{answer.answer_md}} for the owner." }, next: ["notify_owner"] }] : []),
      { id: "notify_owner", type: "notify", config: { channel: "email", to: "owner", subject: "Answer: {{trigger.question}}", body: "{{answer.answer_md}}" }, next: [] },
    ];
    return { text: JSON.stringify({ name: "Answer questions from the webhook", description: ask.slice(0, 300), graph: { nodes } }) };
  },
};

const { app, ctx, close } = await buildApp({
  env, driver, email, fetch: fakeFetch, processor: new FakeProcessor("whsec_devfake"),
  knowledge: { embedder: new FakeEmbedder(), llm: new FakeLlm(), connectorFetch: fakeFetch, token: async () => "fake-oauth-token" },
});
appRef = app;
setMailSender(ctx, mail);
setWorkflowDeps(ctx, { llm: workflowLlm });
setPushSender(async (_c, m) => { pushes.push(m); });
setTxtResolver(async (domain) => {
  const r = txt.get(domain.toLowerCase());
  if (!r) throw Object.assign(new Error(`queryTxt ENOTFOUND ${domain}`), { code: "ENOTFOUND" });
  return r.map((v) => [v]);
});
await app.listen({ port, host });

// The edge's tunnel report: a started instance "connects" right away (no real container or edge here), so instances
// go provisioning/waking → running like they do in production once the runtime dials in.
const { instances } = await import("../src/db/schema");
const { inArray } = await import("drizzle-orm");
const tunnels = setInterval(async () => {
  try {
    const rows = await ctx.db.select().from(instances).where(inArray(instances.status, ["provisioning", "waking"]));
    for (const r of rows) {
      const svc = driver.services.get(r.serviceName);
      if (svc && svc.replicas > 0) await ctx.orchestrator.tunnelChanged(r.userId, r.id, true).catch(() => undefined);
    }
  } catch { /* shutting down */ }
}, 1000);
tunnels.unref();

const helper = createServer(async (req, res) => {
  const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  try {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const b = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown> : {};
    const u = new URL(req.url ?? "/", "http://x");
    const q = (k: string) => u.searchParams.get(k) ?? "";
    const route = `${req.method} ${u.pathname}`;
    if (route === "POST /agent-ask") {
      const agentId = String(b.agentId);
      await ctx.orchestrator.wake(agentId, "dev-fake");
      await ctx.orchestrator.idle();
      const svc = [...driver.services.values()].find((s) => s.spec.userId === agentId);
      if (!svc) return send(404, { error: "no instance" });
      const r = await app.inject({
        method: "POST", url: "/internal/policy/evaluate", headers: { authorization: `Instance ${svc.env.HERMES_INSTANCE_TOKEN}` },
        payload: { tool: b.tool ?? "connected_api", args: b.args ?? { method: "POST", path: "/bills", vendor: "Hexcore Motors" }, context: { tainted: true, taintReasons: ["read an email from outside the company"], runRef: { sessionId: "smoke" }, mode: "manual" } },
      });
      return send(r.statusCode, r.json());
    }
    // A person's own Vixi (their instance) calling control, as the python runtime would: policy evaluate with their
    // saved approval mode, or saving a memory.
    if (route === "POST /evaluate-as" || route === "POST /remember-as") {
      const [p] = await ctx.db.select().from(users).where(eq(users.email, String(b.email).toLowerCase()));
      if (!p) return send(404, { error: "no user" });
      await ctx.orchestrator.wake(p.id, "dev-fake");
      await ctx.orchestrator.idle();
      const svc = [...driver.services.values()].find((x) => x.spec.userId === p.id);
      if (!svc) return send(404, { error: "no instance" });
      const r = route === "POST /evaluate-as"
        ? await app.inject({ method: "POST", url: "/internal/policy/evaluate", headers: { authorization: `Instance ${svc.env.HERMES_INSTANCE_TOKEN}` },
          payload: { tool: b.tool, args: b.args ?? {}, context: { tainted: false, taintReasons: [], runRef: { sessionId: `own-${randomBytes(3).toString("hex")}` }, mode: null } } })
        : await app.inject({ method: "POST", url: "/internal/knowledge/remember", headers: { authorization: `Instance ${svc.env.HERMES_INSTANCE_TOKEN}` },
          payload: { text: b.text, scope: b.scope ?? "agent", ...(b.teamId ? { teamId: b.teamId } : {}) } });
      return send(r.statusCode, r.json());
    }
    if (route === "GET /invite") {
      const inv = email.invites.get(q("email").toLowerCase()) ?? email.invites.get(q("email"));
      return send(inv ? 200 : 404, inv ? { ...inv, token: new URL(inv.url).searchParams.get("token") } : { error: "no invite" });
    }
    if (route === "GET /magic-code") {
      const code = email.sent.get(q("email").toLowerCase()) ?? email.sent.get(q("email"));
      return send(code ? 200 : 404, code ? { code } : { error: "no code" });
    }
    if (route === "GET /notices") return send(200, { notices: email.notices.filter((n) => !q("to") || n.to === q("to")) });
    if (route === "POST /dns") { txt.set(String(b.domain).toLowerCase(), [String(b.txt)]); return send(200, { ok: true }); }
    if (route === "GET /mail") return send(200, { sent: mail.sent });
    if (route === "POST /inbound-email") {
      const body = JSON.stringify({ from: b.from, to: [b.to], subject: b.subject, text: b.text, messageId: `<${randomBytes(6).toString("hex")}@outside.example>` });
      const ts = String(Math.floor(Date.now() / 1000));
      const r = await app.inject({ method: "POST", url: "/v1/integrations/email/inbound?provider=generic", headers: { "content-type": "application/json", "x-tavix-timestamp": ts, "x-tavix-signature": signGeneric(INBOUND_SECRET, ts, body) }, payload: body });
      return send(r.statusCode, r.json());
    }
    if (route === "POST /connect") {
      const [p] = await ctx.db.select().from(users).where(eq(users.email, String(b.email).toLowerCase()));
      if (!p) return send(404, { error: "no user" });
      const connectionId = String(b.connection ?? "google");
      const vaultItemId = await ctx.vault.put(p.id, { service: connectionId, name: `${connectionId} (dev-fake)`, kind: "system", values: { access_token: "fake-oauth-token", refresh_token: "fake-refresh" } });
      await ctx.db.delete(connections).where(and(eq(connections.userId, p.id), eq(connections.connectionId, connectionId)));
      await ctx.db.insert(connections).values({ userId: p.id, connectionId, state: "connected", account: String(b.account ?? p.email), vaultItemId, scopes: ["?"] });
      return send(200, { ok: true });
    }
    if (route === "POST /drive/seed") {
      const owner = String(b.owner).toLowerCase();
      const domain = String(b.domain ?? owner.split("@")[1]);
      const folder = `fold${randomBytes(6).toString("hex")}`;
      const mine = { emailAddress: owner };
      drive.add({ id: folder, name: "Shared drive: Finance", mimeType: "application/vnd.google-apps.folder", owners: [mine], permissions: [{ type: "user", role: "owner", emailAddress: owner }] });
      const salary = drive.add({ id: `sal${randomBytes(5).toString("hex")}`, name: "Salaries 2026.xlsx", parents: [folder], owners: [mine],
        content: "Employee salaries 2026. Dana Ruiz base salary $182,000. SSN 123-45-6789. Bank account routing for payroll.",
        permissions: [{ type: "user", role: "owner", emailAddress: owner }, { type: "anyone", role: "reader" }] });
      const policy = drive.add({ id: `pol${randomBytes(5).toString("hex")}`, name: "Travel policy 2026", parents: [folder], owners: [mine],
        content: "Travel policy 2026. Meals are covered up to $90 per day. Book flights through the travel desk.",
        permissions: [{ type: "user", role: "owner", emailAddress: owner }, { type: "domain", role: "reader", domain }] });
      return send(200, { folderId: folder, folderUrl: `https://drive.google.com/drive/folders/${folder}`, files: [salary.id, policy.id] });
    }
    if (route === "GET /drive/file") { const f = drive.files.get(q("id")); return send(f ? 200 : 404, f ? drive.json(f) : { error: "no file" }); }
    if (route === "GET /sink") return send(200, { url: SINK_URL, deliveries: sink });
    if (route === "GET /instance-events") return send(200, { events: instance.events });
    if (route === "GET /pushes") return send(200, { pushes });
    if (route === "POST /finger" || route === "POST /__mock/finger") {
      execFile(process.env.ADB ?? join(process.env.ANDROID_HOME ?? join(process.env.HOME ?? "", "Library/Android/sdk"), "platform-tools/adb"), ["-e", "emu", "finger", "touch", String(b.finger ?? 1)], (err, out) => send(err ? 500 : 200, err ? { error: String(err) } : { ok: true, out: String(out) }));
      return;
    }
    // What control recorded, for device flows to assert: an approval (status + how it was approved), a proposal, a membership.
    if (route === "GET /check") {
      const out: Record<string, unknown> = {};
      if (q("approval")) {
        const [a] = await ctx.db.select().from(approvals).where(eq(approvals.id, q("approval")));
        const [ev] = await ctx.db.select().from(audit).where(and(eq(audit.target, q("approval")), eq(audit.action, "approval.approve")));
        out.approval = a ? { status: a.status, via: (ev?.meta as { via?: string } | null)?.via ?? null } : null;
      }
      if (q("proposal")) {
        const [t] = await ctx.db.select().from(agentTasks).where(eq(agentTasks.id, q("proposal")));
        out.proposal = t ? { accepted: t.accepted } : null;
      }
      if (q("email")) {
        const [u] = await ctx.db.select().from(users).where(eq(users.email, q("email").toLowerCase()));
        const ms = u ? await ctx.db.select().from(memberships).where(eq(memberships.userId, u.id)) : [];
        out.membership = ms[0] ? { status: ms[0].status, role: ms[0].role } : null;
        out.accessRequests = u ? (await ctx.db.select().from(accessRequests).where(eq(accessRequests.requesterId, u.id))).map((r) => r.status) : [];
      }
      return send(200, out);
    }
    if (route === "GET /healthz") return send(200, { ok: true, db: dbName });
    send(404, { error: "not found" });
  } catch (e) { send(500, { error: String(e) }); }
});
helper.listen(port + 1, host);
console.log(`dev-fake control on http://${host}:${port} (db ${dbName}); helpers on :${port + 1}`);

let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(0), 8000).unref();
    helper.close();
    await close().catch(() => undefined);
    const a = postgres(ADMIN, { max: 1, onnotice: () => {} });
    if (!reuseDb) await a.unsafe(`drop database if exists ${dbName} with (force)`).catch(() => undefined);
    await a.end();
    await rm(blobDir, { recursive: true, force: true }).catch(() => undefined);
    process.exit(0);
  });
}
