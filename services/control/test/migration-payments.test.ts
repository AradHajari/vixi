// 0003_payments_v2 on a database holding v1 rows: float amounts → minor units, string items → structured,
// v1 statuses mapped, ledger kept as "legacy", and the append-only triggers installed.
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "./helpers";

const dir = path.resolve(__dirname, "../drizzle");
const statements = (f: string) => readFileSync(path.join(dir, f), "utf8").split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);

describe("0003_payments_v2 migration", () => {
  it("backfills v1 mandates and ledger", async () => {
    const sql = postgres(await freshDatabase(), { max: 1, onnotice: () => {} });
    try {
      for (const f of ["0000_init.sql", "0001_magenta_mesmero.sql", "0002_connection_scopes.sql"]) for (const st of statements(f)) await sql.unsafe(st);
      const [u] = await sql`insert into users (email, name) values ('m@example.com', 'M') returning id`;
      const [used] = await sql`insert into mandates (user_id, merchant, purpose, amount, currency, items, expires_at, status)
        values (${u!.id}, 'Duffel', 'flight', 42.5, 'CAD', ${sql.json(["1 adult economy"])}, now(), 'used') returning id`;
      const [signed] = await sql`insert into mandates (user_id, merchant, purpose, amount, currency, items, expires_at, status)
        values (${u!.id}, 'Uber', 'ride', 19.99, 'CAD', ${sql.json([])}, now(), 'signed') returning id`;
      await sql`insert into ledger (user_id, mandate_id, merchant, amount, currency, reference) values (${u!.id}, ${used!.id}, 'Duffel', 42.5, 'CAD', 'ord_1')`;
      for (const st of statements("0003_payments_v2.sql")) await sql.unsafe(st);
      const rows = await sql`select id, amount_minor, cap_amount_minor, cap_currency, items, status, amount_captured_minor from mandates order by created_at`;
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      expect(byId[used!.id]).toMatchObject({ amount_minor: "4250", cap_amount_minor: "4250", cap_currency: "CAD", status: "succeeded", amount_captured_minor: "4250", items: [{ name: "1 adult economy", quantity: 1, unitAmountMinor: null }] });
      expect(byId[signed!.id]).toMatchObject({ amount_minor: "1999", status: "expired", items: [] });
      const [l] = await sql`select amount_minor, kind from ledger`;
      expect(l).toMatchObject({ amount_minor: "4250", kind: "legacy" });
      await expect(sql`update ledger set amount_minor = 1`).rejects.toThrow(/append-only/);
      await expect(sql`delete from audit`).resolves.toBeDefined(); // no rows: trigger is per-row
      await sql`insert into audit (actor, action) values ('t', 'x')`;
      await expect(sql`delete from audit`).rejects.toThrow(/append-only/);
      await sql.begin(async (tx) => { await tx`set local hermes.allow_purge = 'on'`; await tx`delete from audit`; });
      expect((await sql`select count(*)::int as n from audit`)[0]!.n).toBe(0);
    } finally { await sql.end(); }
  });
});

describe("0005_payment_routes migration", () => {
  it("keeps v2 payments as pre-v3 (route null, no routes) and enforces one completion per order reference", async () => {
    const sql = postgres(await freshDatabase(), { max: 1, onnotice: () => {} });
    try {
      for (const f of ["0000_init.sql", "0001_magenta_mesmero.sql", "0002_connection_scopes.sql", "0003_payments_v2.sql"]) for (const st of statements(f)) await sql.unsafe(st);
      const [u] = await sql`insert into users (email, name) values ('r@example.com', 'R') returning id`;
      const [v2] = await sql`insert into mandates (user_id, merchant, purpose, amount_minor, currency, items, expires_at, status, cap_currency, cap_amount_minor, processor_payment_id)
        values (${u!.id}, 'Uber', 'ride', 1999, 'CAD', '[]'::jsonb, now(), 'succeeded', 'CAD', 1999, 'pi_123') returning id`;
      await sql`insert into ledger (user_id, mandate_id, kind, merchant, amount_minor, currency, reference) values (${u!.id}, ${v2!.id}, 'capture', 'Uber', 1999, 'CAD', 'pi_123')`;
      for (const st of statements("0005_payment_routes.sql")) await sql.unsafe(st);
      const [row] = await sql`select routes, route, route_reference, verified_by, token_id from mandates where id = ${v2!.id}`;
      expect(row).toEqual({ routes: [], route: null, route_reference: null, verified_by: null, token_id: null });
      const [l] = await sql`select kind, route from ledger`;
      expect(l).toEqual({ kind: "capture", route: null });
      const ins = (ref: string) => sql`insert into mandates (user_id, merchant, purpose, amount_minor, currency, items, expires_at, cap_currency, cap_amount_minor, route, route_reference)
        values (${u!.id}, 'Uber', 'ride', 100, 'CAD', '[]'::jsonb, now(), 'CAD', 100, 'merchant_account', ${ref})`;
      await ins("UBR-1");
      await expect(ins("UBR-1")).rejects.toThrow(/mandates_route_reference_uq/);
    } finally { await sql.end(); }
  });
});
