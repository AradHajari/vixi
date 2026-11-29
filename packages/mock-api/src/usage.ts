// Settings → Usage in the mock API: deterministic made-up usage per person (seeded by user id), shaped like control's
// GET /v1/usage[/items] and /v1/orgs/current/usage[...] (services/control/src/routes/usage.ts).
import {
  UNMETERED_CATEGORIES, USAGE_CATEGORIES, USAGE_RANGES, type OrgUsageMember, type UsageCategory, type UsageCostDay, type UsageItem,
  type UsageRange, type UsageSummary, type UsageTier, type UsageTopItem,
} from "@hermes/protocol";

const DAY = 86_400_000;
const CHATS = ["Trip to Lisbon", "Quarterly report draft", "Fix the login bug", "Grocery plan", "Investor update", "Spanish practice"];
const AUTOS = ["Morning briefing", "Inbox triage", "Weekly expenses"];

function rng(seed: string) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^= h >>> 16) >>> 0) / 4294967296; };
}

const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

/** 120 days of lines for one person, newest last. */
function linesFor(userId: string, now: number): Array<UsageItem & { at: number }> {
  const r = rng(userId);
  const out: Array<UsageItem & { at: number }> = [];
  const today = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  for (let d = 119; d >= 0; d--) {
    const t = today - d * DAY;
    if (r() < 0.18) continue; // quiet day
    const push = (category: UsageCategory, tier: UsageTier, ref: UsageItem["ref"], cost: number, requests: number, units = 0) => {
      const inputTokens = Math.round(cost * 90_000), outputTokens = Math.round(cost * 9_000);
      out.push({ date: ymd(t), at: t + 10 * 3_600_000, category, tier, ref, requests, inputTokens, outputTokens, cacheReadTokens: inputTokens * 3, cacheWriteTokens: Math.round(inputTokens / 4), units, cost: Math.round(cost * 1e4) / 1e4 });
    };
    const ci = Math.floor(r() * CHATS.length);
    push("chat", r() < 0.6 ? "smart" : "fast", { kind: "chat", id: `s${ci}`, title: CHATS[ci]! }, 0.05 + r() * 0.9, 3 + Math.floor(r() * 30));
    if (r() < 0.35) push("helpers", "fast", { kind: "helpers", id: `run${d}`, title: CHATS[ci]! }, 0.04 + r() * 0.5, 4 + Math.floor(r() * 20));
    if (r() < 0.5) { const ai = Math.floor(r() * AUTOS.length); push("automations", "fast", { kind: "automation", id: `a${ai}`, title: AUTOS[ai]! }, 0.01 + r() * 0.12, 1 + Math.floor(r() * 6)); }
    if (r() < 0.12) push("images", "image", { kind: "chat", id: `s${ci}`, title: CHATS[ci]! }, 0.12, 1, 1);
    if (r() < 0.25) push("files", "embed", { kind: "none", id: null, title: null }, 0.001 + r() * 0.004, 2);
  }
  return out;
}

function bounds(range: UsageRange, now: number): { from: number; to: number } {
  const n = new Date(now);
  const today = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate());
  const month = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1);
  switch (range) {
    case "7d": return { from: today - 6 * DAY, to: now };
    case "30d": return { from: today - 29 * DAY, to: now };
    case "90d": return { from: today - 89 * DAY, to: now };
    case "last_month": return { from: Date.UTC(n.getUTCFullYear(), n.getUTCMonth() - 1, 1), to: month };
    default: return { from: month, to: now };
  }
}

const money = (n: number) => Math.round(n * 1e4) / 1e4;

function summarize(lines: Array<UsageItem & { at: number }>, range: UsageRange, now: number, prevLines: Array<UsageItem & { at: number }>): UsageSummary {
  const { from, to } = bounds(range, now);
  const inRange = lines.filter((l) => l.at >= from && l.at < to);
  const totals = { cost: 0, requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: 0 };
  const cat = new Map<UsageCategory, { cost: number; requests: number }>();
  const tier = new Map<UsageTier, { cost: number; requests: number }>();
  const days = new Map<string, UsageCostDay>();
  for (let t = from; t < to; t += DAY) days.set(ymd(t), { date: ymd(t), cost: 0, requests: 0, byCategory: {} });
  const top = new Map<string, UsageTopItem>();
  for (const l of inRange) {
    totals.cost += l.cost; totals.requests += l.requests; totals.inputTokens += l.inputTokens; totals.outputTokens += l.outputTokens;
    totals.cacheReadTokens += l.cacheReadTokens; totals.cacheWriteTokens += l.cacheWriteTokens; totals.units += l.units;
    const c = cat.get(l.category) ?? { cost: 0, requests: 0 }; c.cost += l.cost; c.requests += l.requests; cat.set(l.category, c);
    const tt = tier.get(l.tier) ?? { cost: 0, requests: 0 }; tt.cost += l.cost; tt.requests += l.requests; tier.set(l.tier, tt);
    const d = days.get(l.date); if (d) { d.cost += l.cost; d.requests += l.requests; d.byCategory[l.category] = money((d.byCategory[l.category] ?? 0) + l.cost); }
    if (l.ref.kind === "chat" || l.ref.kind === "automation") {
      const k = `${l.ref.kind}:${l.ref.id}`;
      const x = top.get(k) ?? { kind: l.ref.kind, id: l.ref.id!, title: l.ref.title, cost: 0, requests: 0, lastAt: new Date(l.at).toISOString() };
      x.cost += l.cost; x.requests += l.requests; top.set(k, x);
    }
  }
  const share = (c: number) => (totals.cost > 0 ? Math.round((c / totals.cost) * 1000) / 1000 : 0);
  const tops = [...top.values()].map((x) => ({ ...x, cost: money(x.cost) })).sort((a, b) => b.cost - a.cost);
  const span = to - from;
  return {
    range: { key: range, from: new Date(from).toISOString(), to: new Date(to).toISOString(), days: days.size, tz: "UTC" },
    currency: "CAD",
    totals: { ...totals, cost: money(totals.cost) },
    previous: { cost: money(prevLines.filter((l) => l.at >= from - span && l.at < from).reduce((s, l) => s + l.cost, 0)) },
    byCategory: USAGE_CATEGORIES.map((key) => ({ key, cost: money(cat.get(key)?.cost ?? 0), requests: cat.get(key)?.requests ?? 0, share: share(cat.get(key)?.cost ?? 0) })),
    byTier: [...tier].map(([key, v]) => ({ key, cost: money(v.cost), requests: v.requests, share: share(v.cost) })).sort((a, b) => b.cost - a.cost),
    daily: [...days.values()].map((d) => ({ ...d, cost: money(d.cost) })),
    top: { chats: tops.filter((x) => x.kind === "chat").slice(0, 5), automations: tops.filter((x) => x.kind === "automation").slice(0, 5) },
    unmetered: [...UNMETERED_CATEGORIES],
    syncedAt: new Date(now).toISOString(),
  };
}

interface OrgAccess { orgId: string; permissions: string[]; members: Array<{ id: string; name: string; email: string; role: string; status: string }> }

/** Handles the usage routes, or undefined. `org` = the caller's org membership (null without one). */
export function usageRoute(userId: string, method: string, path: string, query: URLSearchParams, org: OrgAccess | null, now = Date.now()): { status: number; body: unknown } | undefined {
  if (method !== "GET" || !(path.startsWith("/v1/usage") || path.startsWith("/v1/orgs/current/usage"))) return undefined;
  const range = ((USAGE_RANGES as readonly string[]).includes(query.get("range") ?? "") ? query.get("range") : "period") as UsageRange;
  const items = (lines: Array<UsageItem & { at: number }>, withUser?: string) => {
    const { from, to } = bounds(range, now);
    const all = lines.filter((l) => l.at >= from && l.at < to).sort((a, b) => b.date.localeCompare(a.date) || b.cost - a.cost)
      .map(({ at: _at, ...l }) => (withUser ? l : { ...l, userId: undefined }));
    const offset = Number(query.get("cursor") ?? 0) || 0, limit = Math.min(1000, Number(query.get("limit") ?? 200) || 200);
    return { items: all.slice(offset, offset + limit), currency: "CAD", nextCursor: offset + limit < all.length ? String(offset + limit) : null };
  };
  if (path === "/v1/usage") { const l = linesFor(userId, now); return { status: 200, body: summarize(l, range, now, l) }; }
  if (path === "/v1/usage/items") return { status: 200, body: items(linesFor(userId, now)) };
  const forbidden = { status: 403, body: { error: { code: "forbidden", message: "Your role can't do this (needs usage.read)" } } };
  if (!org || !org.permissions.includes("usage.read")) return forbidden;
  const people = org.members.filter((m) => m.status !== "invited");
  const tagged = (id: string) => linesFor(id, now).map((l) => ({ ...l, userId: id }));
  if (path === "/v1/orgs/current/usage") {
    const all = people.flatMap((p) => tagged(p.id));
    const s = summarize(all, range, now, all);
    const { from, to } = bounds(range, now);
    const members: OrgUsageMember[] = people.map((p) => {
      const mine = all.filter((l) => l.userId === p.id && l.at >= from && l.at < to);
      const cost = mine.reduce((a, l) => a + l.cost, 0);
      const byCategory: Partial<Record<UsageCategory, number>> = {};
      for (const l of mine) byCategory[l.category] = money((byCategory[l.category] ?? 0) + l.cost);
      return { userId: p.id, name: p.name, email: p.email, kind: "person" as const, role: p.role, cost: money(cost), requests: mine.reduce((a, l) => a + l.requests, 0), share: s.totals.cost ? Math.round((cost / s.totals.cost) * 1000) / 1000 : 0, byCategory };
    }).sort((a, b) => b.cost - a.cost);
    return { status: 200, body: { ...s, members } };
  }
  const m = /^\/v1\/orgs\/current\/usage\/members\/([^/]+)$/.exec(path);
  if (m) {
    const p = people.find((x) => x.id === decodeURIComponent(m[1]!));
    if (!p) return { status: 404, body: { error: { code: "not_found", message: "Member not found" } } };
    const l = linesFor(p.id, now);
    return { status: 200, body: { ...summarize(l, range, now, l), member: { userId: p.id, name: p.name, email: p.email, kind: "person", role: p.role } } };
  }
  if (path === "/v1/orgs/current/usage/items") {
    const member = query.get("member");
    const ids = member ? people.filter((p) => p.id === member).map((p) => p.id) : people.map((p) => p.id);
    if (member && !ids.length) return { status: 404, body: { error: { code: "not_found", message: "Member not found" } } };
    return { status: 200, body: items(ids.flatMap(tagged), "yes") };
  }
  return undefined;
}
