// Settings -> Coding agents. Control never reaches the computer
// itself: the Vixi app/node on that computer REPORTS what it detected and meters, and POLLS for requests (connect, live test) that the
// screen queues here. The account-wide on/off lives here so Lanes B/C read it with `agentEnabled` / `disabledAgents`.
import { and, asc, eq, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../context";
import { codingAgentCommands as cmds, codingAgentPrefs as prefs, CODING_AGENTS, type CodingAgent } from "../db/coding-agents-schema";
import { devices } from "../db/schema";

import { PLATFORM_HELD } from "./connections";
import { invalid, notFound } from "../lib/errors";

import { codingMeterForVixi } from "./coding-usage";
export const AgentParam = z.enum(CODING_AGENTS);
const Detected = z.object({
  installed: z.boolean(), version: z.string().max(40).nullish(), loggedIn: z.boolean().default(false),
  auth: z.enum(["subscription", "api_key"]).nullish(), plan: z.string().max(40).nullish(),
  connect: z.array(z.enum(["cli_login", "api_key", "none"])).max(3).default([]), keySet: z.boolean().default(false), installHint: z.string().max(200).nullish(),
});
export const ReportBody = z.object({
  computerName: z.string().max(120).nullish(),
  agents: z.record(z.string(), Detected),
  meters: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),   // usage.meters output per agent
});
export const DoneBody = z.object({ ok: z.boolean(), ms: z.number().int().min(0).max(600_000).nullish(), message: z.string().max(500).nullish(), loggedIn: z.boolean().optional() });

const NAMES: Record<CodingAgent, string> = { hermes: "Vixi", "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", cursor: "Cursor", antigravity: "Antigravity", gemini: "Gemini CLI" };
const iso = (d: Date | null) => d?.toISOString() ?? null;

export async function listAgents(ctx: Ctx, userId: string) {
  const rows = await ctx.db.select().from(prefs).where(eq(prefs.userId, userId));
  const by = new Map(rows.map((r) => [r.agent, r]));
  const reported = rows.some((r) => r.detectedAt);
  const nodes = await ctx.db.select({ id: devices.id }).from(devices)
    .where(and(eq(devices.userId, userId), eq(devices.platform, "node"), ne(devices.publicKey, PLATFORM_HELD), isNull(devices.revokedAt)));
  if (!reported && nodes.length === 0) return [];   // no computer: the screen says so
  return CODING_AGENTS.map((id) => {
    const r = by.get(id);
    const d = (r?.detected ?? {}) as Partial<z.infer<typeof Detected>>;
    const own = id === "hermes";
    return {
      id, installed: own || !!d.installed, version: own ? null : d.version ?? null, loggedIn: own || !!d.loggedIn,
      auth: own ? null : d.auth ?? (d.loggedIn ? "subscription" : null), plan: d.plan ?? null,
      connect: own ? ["none"] : d.connect?.length ? d.connect : ["cli_login", "api_key"], keySet: !!d.keySet,
      enabled: r?.enabled ?? true,
      check: { state: r?.checkState ?? (own ? "ok" : "never"), at: iso(r?.checkAt ?? null), ms: r?.checkMs ?? null, message: r?.checkMessage ?? null },
      computerName: own ? null : r?.computerName ?? null, installHint: d.installHint ?? null,
    };
  });
}

async function upsert(ctx: Ctx, userId: string, agent: CodingAgent, set: Partial<typeof prefs.$inferInsert>) {
  await ctx.db.insert(prefs).values({ userId, agent, ...set }).onConflictDoUpdate({ target: [prefs.userId, prefs.agent], set });
}

export async function setEnabled(ctx: Ctx, userId: string, agent: CodingAgent, enabled: boolean) {
  if (agent === "hermes" && !enabled) throw invalid("Vixi's own agent always stays on, so Vixi can still work when no other agent is available.");
  await upsert(ctx, userId, agent, { enabled });
}

/** For Lanes B/C: an agent the user switched off in Settings is never used, in any project. */
export async function disabledAgents(ctx: Ctx, userId: string): Promise<CodingAgent[]> {
  const rows = await ctx.db.select({ agent: prefs.agent }).from(prefs).where(and(eq(prefs.userId, userId), eq(prefs.enabled, false)));
  return rows.map((r) => r.agent);
}
/**
 * Account-wide availability for every chat (project or not): the agents the paired computer reports as installed and signed in
 * (or holding a key) that the user has not switched off. `computer` says whether any computer has reported at all, so the agent
 * can tell "pair a computer" from "connect Claude Code". The project policy only narrows this list.
 */
export async function codingReady(ctx: Ctx, userId: string): Promise<{ ready: CodingAgent[]; computer: boolean }> {
  const rows = await ctx.db.select().from(prefs).where(eq(prefs.userId, userId));
  const ready = rows.filter((r) => {
    const d = (r.detected ?? {}) as Partial<z.infer<typeof Detected>>;
    return r.agent !== "hermes" && r.enabled && !!d.installed && (!!d.loggedIn || !!d.keySet);
  }).map((r) => r.agent);
  return { ready, computer: rows.some((r) => r.detectedAt) };
}
export const agentEnabled = async (ctx: Ctx, userId: string, agent: CodingAgent) => !(await disabledAgents(ctx, userId)).includes(agent);

export async function report(ctx: Ctx, userId: string, body: z.infer<typeof ReportBody>) {
  const now = new Date(ctx.clock.now());
  for (const [id, d] of Object.entries(body.agents)) {
    const a = AgentParam.safeParse(id);
    if (!a.success || a.data === "hermes") continue;
    await upsert(ctx, userId, a.data, { detected: d, detectedAt: now, computerName: body.computerName ?? null, ...(body.meters?.[id] ? { meter: body.meters[id] } : {}) });
  }
}

/** Queue a request for the computer; `check` waits (long poll) for the answer, `connect` returns at once (the screen polls the list). */
export async function queue(ctx: Ctx, userId: string, agent: CodingAgent, kind: "connect" | "check") {
  await ctx.db.delete(cmds).where(and(eq(cmds.userId, userId), eq(cmds.agent, agent), eq(cmds.kind, kind), eq(cmds.state, "pending")));
  const [c] = await ctx.db.insert(cmds).values({ userId, agent, kind }).returning({ id: cmds.id });
  return c!.id;
}
export async function awaitResult(ctx: Ctx, userId: string, id: string, timeoutMs: number): Promise<{ ok: boolean; ms: number | null; message: string | null } | null> {
  const until = ctx.clock.now() + timeoutMs;
  for (;;) {
    const [c] = await ctx.db.select().from(cmds).where(and(eq(cmds.id, id), eq(cmds.userId, userId)));
    if (c?.state === "done") { const r = (c.result ?? {}) as { ok?: boolean; ms?: number | null; message?: string | null }; return { ok: !!r.ok, ms: r.ms ?? null, message: r.message ?? null }; }
    if (ctx.clock.now() >= until) return null;
    await new Promise((r) => setTimeout(r, 400));
  }
}
export async function pending(ctx: Ctx, userId: string) {
  return ctx.db.select({ id: cmds.id, agent: cmds.agent, kind: cmds.kind }).from(cmds).where(and(eq(cmds.userId, userId), eq(cmds.state, "pending"))).orderBy(asc(cmds.createdAt)).limit(10);
}
export async function finish(ctx: Ctx, userId: string, id: string, b: z.infer<typeof DoneBody>) {
  const [c] = await ctx.db.update(cmds).set({ state: "done", doneAt: new Date(ctx.clock.now()), result: b }).where(and(eq(cmds.id, id), eq(cmds.userId, userId), eq(cmds.state, "pending"))).returning();
  if (!c) throw notFound("Request not found");
  if (c.kind === "check") {
    const ok = b.ok;
    await upsert(ctx, userId, c.agent as CodingAgent, { checkState: ok ? "ok" : "failed", checkAt: new Date(ctx.clock.now()), checkMs: ok ? b.ms ?? null : null, checkMessage: ok ? null : b.message ?? `${NAMES[c.agent as CodingAgent]} didn’t answer. Check its sign-in, then press Test again.` });
  }
}

/** Usage meter -> the screen's AgentUsage (docs/factory/USAGE-METERS.md: windows[{id,usedFraction,resetsAt,status}], tokens{day,week,month}). Never invents a number. */
export function toUsage(agent: CodingAgent, m: Record<string, any> | null | undefined, syncedAt: Date | null) {
  const per = (p: any) => {
    if (!p) return null;
    const parts = [p.input, p.output, p.reasoning].filter((x) => typeof x === "number");
    return { tokens: parts.length ? parts.reduce((a: number, b: number) => a + b, 0) : null, costUsd: typeof p.costUsd === "number" ? p.costUsd : null };
  };
  if (!m) return { agent, plan: null, source: "none", windows: [], session: null, week: null, month: null, byProject: [], syncedAt: null };
  const windows = (Array.isArray(m.windows) ? m.windows : []).map((w: any) => ({ window: String(w.id ?? "primary"), utilization: typeof w.usedFraction === "number" ? w.usedFraction : null, resetsAt: typeof w.resetsAt === "string" ? w.resetsAt : null, status: ["ok", "warning", "limited"].includes(w.status) ? w.status : "ok" }));
  const t = m.tokens ?? {};
  const [d, w, mo] = [per(t.day), per(t.week), per(t.month)];
  const any = windows.length > 0 || [d, w, mo].some((p) => p && (p.tokens !== null || p.costUsd !== null));
  return {
    agent, plan: typeof m.plan === "string" ? m.plan : null, source: any ? "provider" : "none", windows, session: d, week: w, month: mo,
    byProject: (Array.isArray(m.byProject) ? m.byProject : []).map((p: any) => ({ projectId: String(p.projectId ?? p.project ?? ""), name: String(p.name ?? p.project ?? ""), tokens: typeof p.tokens === "number" ? p.tokens : null, costUsd: typeof p.costUsd === "number" ? p.costUsd : null })),
    syncedAt: iso(syncedAt),
  };
}
export async function usage(ctx: Ctx, userId: string) {
  const rows = await ctx.db.select().from(prefs).where(eq(prefs.userId, userId));
  const list = CODING_AGENTS.filter((a) => a !== "hermes").map((a) => { const r = rows.find((x) => x.agent === a); return toUsage(a, r?.meter, r?.detectedAt ?? null); });
  const hm = await codingMeterForVixi(ctx, userId);   // Vixi's own plan meter, from the usage ledger
  return [...list, toUsage("hermes" as CodingAgent, hm as Record<string, any>, new Date(ctx.clock.now()))];
}
