import { describe, expect, it } from "vitest";
import { usageRoute } from "./usage";

const NOW = Date.parse("2026-11-08T15:00:00Z");
const q = (s = "") => new URLSearchParams(s);

describe("mock usage", () => {
  it("answers personal and org usage; org view needs usage.read", () => {
    const s = usageRoute("u1", "GET", "/v1/usage", q("range=30d"), null, NOW)!.body as { daily: unknown[]; totals: { cost: number }; byCategory: Array<{ key: string }> };
    expect(s.daily).toHaveLength(30);
    expect(s.totals.cost).toBeGreaterThan(0);
    expect(s.byCategory.map((c) => c.key)).toContain("helpers");
    expect(usageRoute("u1", "GET", "/v1/orgs/current/usage", q(), null, NOW)!.status).toBe(403);
    const org = { orgId: "o", permissions: ["usage.read"], members: [{ id: "u1", name: "A", email: "a@x", role: "owner", status: "active" }, { id: "u2", name: "B", email: "b@x", role: "member", status: "active" }] };
    const o = usageRoute("u1", "GET", "/v1/orgs/current/usage", q("range=7d"), org, NOW)!.body as { members: unknown[] };
    expect(o.members).toHaveLength(2);
    expect(usageRoute("u1", "GET", "/v1/orgs/current/usage/members/zz", q(), org, NOW)!.status).toBe(404);
    const items = usageRoute("u1", "GET", "/v1/orgs/current/usage/items", q("range=30d&member=u2"), org, NOW)!.body as { items: Array<{ userId?: string }> };
    expect(items.items.length).toBeGreaterThan(0);
    expect(items.items.every((i) => i.userId === "u2")).toBe(true);
  });
});
