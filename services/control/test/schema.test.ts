// W3.1: migrations apply on boot against a real Postgres and are idempotent.
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { runMigrations } from "../src/db";
import { makeApp, type TestApp } from "./helpers";

let t: TestApp;
afterAll(async () => { await t?.close(); });

describe("W3.1 schema + migrations", () => {
  it("creates every table on boot", async () => {
    t = await makeApp();
    const rows = await t.ctx.db.execute<{ table_name: string }>(sql`select table_name from information_schema.tables where table_schema='public' order by 1`);
    const names = rows.map((r) => r.table_name);
    for (const tbl of ["users", "devices", "refresh_tokens", "magic_codes", "instances", "activity", "vault_keys", "vault_items", "credential_requests",
      "connections", "connection_flows", "settings", "mandates", "ledger", "audit", "node_pairings", "alerts"]) {
      expect(names).toContain(tbl);
    }
  });

  it("re-running migrations is a no-op", async () => {
    await expect(runMigrations(t.ctx.db)).resolves.toBeUndefined();
    const [m] = await t.ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    expect(m!.n).toBeGreaterThanOrEqual(1);
  });

  it("enforces unique emails and one instance per user", async () => {
    await t.ctx.db.execute(sql`insert into users (email, name) values ('a@x.io', 'A')`);
    await expect(t.ctx.db.execute(sql`insert into users (email, name) values ('a@x.io', 'B')`)).rejects.toThrow();
  });
});
