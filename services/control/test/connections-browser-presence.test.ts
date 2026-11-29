// S9 (owner PDF p2-3): GET /v1/connections says, for each paired browser, whether its extension is online now and when it
// was last seen, so a stale "Chrome on Mac" pairing no longer reads as a working connection.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { devices } from "../src/db/schema";
import { makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

const conn = async (headers: Record<string, string>, id: string) =>
  (await t.app.inject({ method: "GET", url: "/v1/connections", headers })).json().find((c: { id: string }) => c.id === id);

describe("browser presence on the Chrome connection", () => {
  it("lists each paired browser with online and lastSeenAt; a stale pairing is connected but offline", async () => {
    const u = await signup(t);
    expect((await conn(u.headers, "chrome")).browsers).toBeUndefined(); // nothing paired: no list at all
    const old = new Date(t.clock.now() - 3 * 86400_000);
    const [stale] = await t.ctx.db.insert(devices).values({ userId: u.auth.user.id, name: "Chrome on Mac", platform: "browser", os: "chrome", publicKey: "pk-stale", lastSeenAt: old }).returning();
    const c = await conn(u.headers, "chrome");
    expect(c).toMatchObject({ state: "connected", account: "Chrome on Mac" });
    expect(c.browsers).toEqual([{ id: stale!.id, name: "Chrome on Mac", online: false, lastSeenAt: old.toISOString() }]);

    // The extension links again: it is online (the last_seen window, as no edge marker is kept in tests).
    await t.ctx.db.update(devices).set({ lastSeenAt: new Date(t.clock.now()) }).where(eq(devices.id, stale!.id));
    expect((await conn(u.headers, "chrome")).browsers[0]).toMatchObject({ id: stale!.id, online: true });

    // A second browser that never linked, a Safari pairing and a revoked one: only Chromium-family, non-revoked rows.
    const [edge] = await t.ctx.db.insert(devices).values({ userId: u.auth.user.id, name: "Edge on PC", platform: "browser", os: "edge", publicKey: "pk-edge" }).returning();
    await t.ctx.db.insert(devices).values({ userId: u.auth.user.id, name: "Old Chrome", platform: "browser", os: "chrome", publicKey: "pk-rev", revokedAt: new Date(t.clock.now()) });
    await t.ctx.db.insert(devices).values({ userId: u.auth.user.id, name: "Safari", platform: "browser", os: "safari", publicKey: "pk-saf" });
    const both = (await conn(u.headers, "chrome")).browsers as Array<{ id: string; online: boolean; lastSeenAt: string | null }>;
    expect(both.map((b) => b.id).sort()).toEqual([stale!.id, edge!.id].sort());
    expect(both.find((b) => b.id === edge!.id)).toMatchObject({ online: false, lastSeenAt: null });
    expect((await conn(u.headers, "safari")).browsers).toEqual([expect.objectContaining({ name: "Safari", online: false })]);
    // Other connections are untouched.
    expect((await conn(u.headers, "github")).browsers).toBeUndefined();
  });

  it("never shows another person's browsers", async () => {
    const a = await signup(t), b = await signup(t);
    await t.ctx.db.insert(devices).values({ userId: a.auth.user.id, name: "A's Chrome", platform: "browser", os: "chrome", publicKey: "pk-a" });
    expect((await conn(b.headers, "chrome")).state).toBe("not_connected");
    expect((await conn(b.headers, "chrome")).browsers).toBeUndefined();
  });
});
