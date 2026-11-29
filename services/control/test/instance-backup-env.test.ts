// Per-user volume backups: instances get HERMES_BACKUP=1 and fetch prefix-scoped temporary credentials per run; control says so
// (alert) when it isn't, instead of instances silently running without backups.
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { alerts, instances } from "../src/db/schema";
import { makeApp, signup } from "./helpers";

const SECRET = "test-backup-secret-0123456789-abcdefghijk";

describe("instance backup env", () => {
  it("configured: only HERMES_BACKUP=1 reaches the instance; no bucket key, repository or password in its env", async () => {
    const t = await makeApp({ env: { BACKUP_S3_ENDPOINT: "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/", BACKUP_ACCESS_KEY_ID: "AKIATEST", BACKUP_SECRET_ACCESS_KEY: "s3cret", BACKUP_PASSWORD_SECRET: SECRET, BACKUP_R2_API_TOKEN: "cf-token" } });
    try {
      const s = await signup(t);
      const svc = [...t.driver.services.values()].find((x) => x.spec.userId === s.auth.user.id)!;
      expect(svc.env.HERMES_BACKUP).toBe("1");
      expect(Object.keys(svc.env).filter((k) => k.startsWith("RESTIC_") || k.startsWith("AWS_"))).toEqual([]);
      expect(JSON.stringify(svc.env)).not.toContain("s3cret");
      expect(await t.ctx.db.select().from(alerts).where(eq(alerts.kind, "backups.not_configured"))).toHaveLength(0);
    } finally { await t.close(); }
  });

  it("credentials: R2 temporary credentials scoped to users/<instanceId>/, parented by the control key", async () => {
    const calls: { url: string; body: any; auth: string }[] = [];
    const fetchStub = (async (url: string, init: RequestInit) => {
      if (String(url).includes("/r2/temp-access-credentials")) {
        calls.push({ url: String(url), body: JSON.parse(String(init.body)), auth: String((init.headers as Record<string, string>).authorization) });
        return new Response(JSON.stringify({ success: true, result: { accessKeyId: "tmpak", secretAccessKey: "tmpsk", sessionToken: "tmpst" } }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const t = await makeApp({ fetch: fetchStub, env: { BACKUP_S3_ENDPOINT: "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com", BACKUP_ACCESS_KEY_ID: "AKIATEST", BACKUP_SECRET_ACCESS_KEY: "s3cret", BACKUP_PASSWORD_SECRET: SECRET, BACKUP_R2_API_TOKEN: "cf-token" } });
    try {
      const s = await signup(t);
      const svc = [...t.driver.services.values()].find((x) => x.spec.userId === s.auth.user.id)!;
      const [row] = await t.ctx.db.select().from(instances).where(eq(instances.userId, s.auth.user.id));
      const res = await t.app.inject({ method: "GET", url: "/internal/instance/backup-credentials", headers: { authorization: `Instance ${svc.env.HERMES_INSTANCE_TOKEN}` } });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({
        repository: `s3:https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/hermes-cloud-backups/users/${row!.id}`,
        password: createHmac("sha256", SECRET).update(`restic:${row!.id}`).digest("hex"),
        accessKeyId: "tmpak", secretAccessKey: "tmpsk", sessionToken: "tmpst",
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toContain("/accounts/0123456789abcdef0123456789abcdef/r2/temp-access-credentials");
      expect(calls[0]!.auth).toBe("Bearer cf-token");
      expect(calls[0]!.body).toMatchObject({ bucket: "hermes-cloud-backups", parentAccessKeyId: "AKIATEST", permission: "object-read-write", prefixes: [`users/${row!.id}/`] });
      const anon = await t.app.inject({ method: "GET", url: "/internal/instance/backup-credentials" });
      expect(anon.statusCode).toBe(401);
    } finally { await t.close(); }
  });

  it("not configured: no RESTIC env, and one critical alert (not silence)", async () => {
    const t = await makeApp({});
    try {
      const a = await signup(t); const b = await signup(t);
      for (const s of [a, b]) {
        const svc = [...t.driver.services.values()].find((x) => x.spec.userId === s.auth.user.id)!;
        expect(Object.keys(svc.env).filter((k) => k.startsWith("RESTIC_") || k.startsWith("AWS_"))).toEqual([]);
      }
      const rows = await t.ctx.db.select().from(alerts).where(eq(alerts.kind, "backups.not_configured"));
      expect(rows).toHaveLength(1);
      expect(rows[0]!.severity).toBe("critical");
    } finally { await t.close(); }
  });
});
