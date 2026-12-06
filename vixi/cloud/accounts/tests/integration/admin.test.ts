import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { desc, eq } from "drizzle-orm";
import pino from "pino";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as download } from "@/app/api/admin/diagnostics/[id]/download/route";
import { POST as instanceAction } from "@/app/api/admin/instances/[slug]/[action]/route";
import { getDb } from "@/db";
import { auditEvent, diagnosticReport, instance } from "@/db/schema/app";
import { MemoryObjectStore, setObjectStoreForTests } from "@/lib/object-store";
import { startOpsApi, type AgentOps } from "@/provisioner/ops-api";
import { BASE, installFakes, resetDb, signUpVerified, type Harness } from "./helpers";

const calls: string[] = [];
const fakeOps: AgentOps = {
  ping: async () => "test",
  stats: async () => null,
  logs: async () => null,
  restart: async (name) => (calls.push(`restart:${name}`), true),
  stop: async (name) => (calls.push(`stop:${name}`), true),
};
let server: ReturnType<typeof startOpsApi>;
let h: Harness;
const store = new MemoryObjectStore();

beforeAll(async () => {
  server = startOpsApi(fakeOps, 0, pino({ level: "silent" }));
  await new Promise((r) => server.once("listening", r));
  vi.stubEnv("VIXI_OPS_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});
afterAll(() => {
  server.close();
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  await resetDb();
  h = installFakes();
  calls.length = 0;
  vi.stubEnv("VIXI_ADMIN_EMAILS", "boss@example.com");
  setObjectStoreForTests(store);
});
afterEach(() => setObjectStoreForTests(undefined));

async function agentFor(userId: string) {
  const [row] = await getDb()
    .insert(instance)
    .values({ userId, slug: "abc123defg", status: "running", containerName: "vixi-agent-abc123defg", volumeName: "vixi-agent-abc123defg-data" })
    .returning();
  if (!row) throw new Error("no instance row");
  return row;
}

const act = (req: Request, slug: string, action: string) => instanceAction(req, { params: Promise.resolve({ slug, action }) });

describe("admin API", () => {
  it("is a 404 for anyone not on the allowlist, and refuses cross-site posts", async () => {
    const { browser: user, userId } = await signUpVerified(h, "someone@example.com");
    await agentFor(userId);
    const res = await act(user.request("/api/admin/instances/abc123defg/restart", { method: "POST" }), "abc123defg", "restart");
    expect(res.status).toBe(404);
    const anon = new Request(`${BASE}/api/admin/instances/abc123defg/restart`, { method: "POST", headers: { origin: BASE } });
    expect((await act(anon, "abc123defg", "restart")).status).toBe(404);

    const { browser: boss } = await signUpVerified(h, "boss@example.com");
    const cross = boss.request("/api/admin/instances/abc123defg/restart", { method: "POST" });
    cross.headers.set("origin", "https://evil.example");
    expect((await act(cross, "abc123defg", "restart")).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("sleeps and restarts an agent through the provisioner, and audits each", async () => {
    const { userId } = await signUpVerified(h, "owner@example.com");
    const row = await agentFor(userId);
    const { browser: boss, userId: bossId } = await signUpVerified(h, "boss@example.com");

    const sleep = await act(boss.request("/api/admin/instances/abc123defg/sleep", { method: "POST" }), "abc123defg", "sleep");
    expect(sleep.status).toBe(200);
    expect((await getDb().select().from(instance).where(eq(instance.id, row.id)))[0]?.status).toBe("sleeping");
    const restart = await act(boss.request("/api/admin/instances/abc123defg/restart", { method: "POST" }), "abc123defg", "restart");
    expect(restart.status).toBe(200);
    expect(calls).toEqual(["stop:vixi-agent-abc123defg", "restart:vixi-agent-abc123defg"]);

    const events = await getDb().select().from(auditEvent).where(eq(auditEvent.userId, userId)).orderBy(desc(auditEvent.createdAt));
    expect(events.map((e) => e.action).filter((a) => a.startsWith("admin."))).toEqual(["admin.instance.restart", "admin.instance.sleep"]);
    expect(events[0]?.data).toMatchObject({ adminId: bossId, adminEmail: "boss@example.com", slug: "abc123defg" });
    expect((await act(boss.request("/api/admin/instances/nope/sleep", { method: "POST" }), "nope", "sleep")).status).toBe(404);
  });

  it("serves a diagnostics bundle to admins only, and audits the download", async () => {
    const { browser: owner, userId } = await signUpVerified(h, "owner@example.com");
    const gz = gzipSync(JSON.stringify({ format: "hermes-debug-share/1", redacted: true, files: { report: "hello" } }));
    await store.put("diagnostics/test.json.gz", gz, "application/gzip");
    const [report] = await getDb()
      .insert(diagnosticReport)
      .values({
        userId,
        source: "app",
        status: "uploaded",
        objectKey: "diagnostics/test.json.gz",
        contentType: "application/gzip",
        sizeBytes: gz.length,
        uploadedAt: new Date(),
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
      })
      .returning();
    if (!report) throw new Error("no report row");
    const params = { params: Promise.resolve({ id: report.id }) };
    expect((await download(owner.request(`/api/admin/diagnostics/${report.id}/download`), params)).status).toBe(404);

    const { browser: boss } = await signUpVerified(h, "boss@example.com");
    const res = await download(boss.request(`/api/admin/diagnostics/${report.id}/download`), params);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/gzip");
    expect(Buffer.from(await res.arrayBuffer()).equals(gz)).toBe(true);
    const audit = await getDb().select().from(auditEvent).where(eq(auditEvent.action, "admin.diagnostics.downloaded"));
    expect(audit).toHaveLength(1);
    expect(audit[0]?.userId).toBe(userId);
  });
});
