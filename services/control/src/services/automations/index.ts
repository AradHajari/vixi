// Automations: public surface for routes, lane A (occurrences, emitPersonal) and the job runner.
import { AutomationFromRunBody, SignalBody, type AutomationDto } from "@hermes/protocol";
import { and, eq, isNull, lt, lte, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Ctx } from "../../context";
import { automations, changes, todos } from "../../db/schema";
import { hmac, safeEqual, sha256 } from "../../lib/crypto";
import { forbidden, invalid, notFound } from "../../lib/errors";
import { onTodoEvent, todoDto, undoTodoChange } from "../todos";
import { type AutoActor, automationDto, createAutomation, setMirrorHook, getAutomation, schedule, startAutomationWorker, sweepAutomations, undoAutomationChange } from "./engine";
import { ensureGmailWatch, renewGmailWatches } from "./gmail";
import { ImportBody, mapLegacyJob } from "./legacy";
import { pollDue } from "./pollers";
import { emitPersonal, fireFor, runForSession } from "./router";
import "./run";
import { localDate } from "./tz";
import { userTime } from "./user-time";
import { registerUndo } from "../changes";
import { cal } from "../todos/calendar-port";
import { occurrences as aiOccurrences } from "./occurrences";
import { onSlackEvent } from "../../integrations/hooks";
import { slackConnectionEvent } from "./connection-events";
import { sweepDevices } from "./devices";
import { sendEventReminders } from "./event-reminders";
import { releaseDue } from "./run";

export { occurrences } from "./occurrences";
export { emitPersonal, runForSession } from "./router";
export type { PersonalEvent, PersonalSource } from "./router";
export * from "./engine";
export { finishRun, setAutomationPush, setTurnEndGrace, setStopRetry, stopWork, executeRun, releaseHeld, releaseDue, automationPrompt, runTimeText, pushRaw, setAgentRunHooks, RUN_RULES, NEEDS_INPUT, neutralise, triggerBlock } from "./run";
export type { AgentRunHooks } from "./run";
export { deviceSeen, sweepDevices } from "./devices";
export { emitConnectionEvent } from "./connection-events";
export { sendEventReminders, setEventReminderPush, dueReminders } from "./event-reminders";
export { handleGmailPush } from "./gmail";

let wired = false;
/** Runtime wiring (called from route registration and the job runner, never at import: avoids module-cycle order issues). Idempotent. */
export function wireAutomations() {
  if (wired) return;
  wired = true;
  // connection_event: the user's own Slack events through the Vixi AI Slack app (connection-events.ts lists the others).
  onSlackEvent((ctx, e) => slackConnectionEvent(ctx, e));
  // Lane A2: keep the "Vixi AI" Google calendar mirror in step with automation changes / next runs.
  setMirrorHook((ctx, userId) => { try { cal.scheduleAiMirror(ctx, userId); } catch (err) { ctx.log.warn({ err: String(err) }, "ai mirror schedule failed"); } });
  onTodoEvent(async (ctx, userId, e) => {
    if (e.kind === "deleted" || e.kind === "updated") return;
    await emitPersonal(ctx, userId, { source: "todo", kind: e.kind, data: { todo: e.todo, id: e.todo.id }, causedBy: e.causedBy });
  });
  // Lane A: undo for todo/automation changes, the calendar AI layer, calendar changes → calendar_change / calendar_relative.
  registerUndo("todo", (ctx, userId, c) => undoTodoChange(ctx, userId, c));
  registerUndo("automation", (ctx, userId, c) => undoAutomationChange(ctx, userId, c));
  cal.registerAiOccurrences((ctx, userId, from, to) => aiOccurrences(ctx, userId, from, to));
  cal.onCalendarChange(async (ctx, e) => {
    // Loop guard: a change made from an automation run's session carries that run as causedBy.
    let causedBy: string | null = null;
    if (e.changeId && e.actor !== "provider") {
      const [c] = await ctx.db.select({ sessionId: changes.sessionId }).from(changes).where(eq(changes.id, e.changeId));
      causedBy = await runForSession(ctx, e.userId, c?.sessionId);
    }
    await emitPersonal(ctx, e.userId, { source: "calendar", kind: e.kind, data: { event: e.event, id: e.eventId, calendarId: e.calendarId }, causedBy });
  });
}

// ───────────── todo due / overdue ─────────────

/** Minutely: todos whose time just came (`due`) and date-only todos past their day (`overdue`), once each (dedupe). */
export async function emitTodoDue(ctx: Ctx): Promise<number> {
  const nowMs = ctx.clock.now();
  const watchers = await ctx.db.selectDistinct({ userId: automations.userId }).from(automations)
    .where(and(eq(automations.state, "active"), isNull(automations.deletedAt), sql`${automations.trigger}->>'type' = 'todo'`, sql`${automations.trigger}->>'on' in ('due','overdue')`));
  let n = 0;
  for (const { userId } of watchers) {
    const due = await ctx.db.select().from(todos).where(and(eq(todos.userId, userId), isNull(todos.doneAt), isNull(todos.deletedAt), lte(todos.dueAt, new Date(nowMs)), sql`${todos.dueAt} > ${new Date(nowMs - 3600_000)}`)).limit(100);
    for (const t of due) n += (await emitPersonal(ctx, userId, { source: "todo", kind: "due", data: { todo: todoDto(t), id: t.id } })).length;
    const { tz } = await userTime(ctx, userId);
    const today = localDate(nowMs, tz);
    const over = await ctx.db.select().from(todos).where(and(eq(todos.userId, userId), isNull(todos.doneAt), isNull(todos.deletedAt), lt(todos.dueDate, today))).limit(100);
    for (const t of over) n += (await emitPersonal(ctx, userId, { source: "todo", kind: "overdue", data: { todo: todoDto(t), id: t.id } })).length;
  }
  return n;
}

// ───────────── webhook trigger ─────────────

/** POST /v1/hooks/a/:automationId/:secret (+ optional x-vixi-signature: sha256=<hex hmac of raw body with the secret>). */
export async function handleAutomationWebhook(ctx: Ctx, id: string, secret: string, body: unknown, headers: Record<string, unknown>, rawBody?: string) {
  const [a] = await ctx.db.select().from(automations).where(and(eq(automations.id, id), isNull(automations.deletedAt))).catch(() => []);
  if (!a || a.trigger.type !== "webhook" || !a.secretHash || !safeEqual(sha256(secret), a.secretHash)) throw notFound("Unknown webhook");
  const sig = headers["x-vixi-signature"];
  if (typeof sig === "string" && sig) {
    const want = hmac(secret, rawBody ?? JSON.stringify(body ?? {}));
    if (!safeEqual(sig.replace(/^sha256=/, ""), want)) throw forbidden("bad signature");
  }
  if (a.state !== "active") return { accepted: false, reason: a.state };
  const payload = JSON.stringify(body ?? {}).length > 20_000 ? { truncated: true, preview: JSON.stringify(body).slice(0, 20_000) } : body;
  // Providers that retry send the same delivery id: x-delivery-id, or x-request-id when that is all they set.
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);
  const deliveryId = str(headers["x-delivery-id"]) ?? str(headers["x-request-id"]);
  const run = await fireFor(ctx, a, { source: "webhook", kind: "called", data: { payload, deliveryId } }, 0,
    deliveryId ? `wh:${deliveryId}` : `wh:${ctx.clock.now()}:${Math.random().toString(36).slice(2, 8)}`);
  return { accepted: !!run, runId: run?.id ?? null };
}

// ───────────── signals (device location / device state) ─────────────

export async function handleSignal(ctx: Ctx, userId: string, raw: unknown) {
  const p = SignalBody.safeParse(raw);
  if (!p.success) throw invalid(p.error.issues[0]?.message ?? "invalid signal");
  const b = p.data;
  if (b.automationId) await getAutomation(ctx, userId, b.automationId);
  const runs = await emitPersonal(ctx, userId, { source: b.kind, kind: b.on, data: { ...b.data, ...(b.automationId ? { automationId: b.automationId } : {}), id: `${b.on}:${ctx.clock.now()}` } });
  return { runs: runs.map((r) => r.id) };
}

// ───────────── legacy import + from-run ─────────────

export async function importLegacy(ctx: Ctx, userId: string, raw: unknown, a: AutoActor) {
  const p = ImportBody.safeParse(raw);
  if (!p.success) throw invalid(p.error.issues[0]?.message ?? "invalid import");
  const imported: Array<{ legacyJobId: string; automationId: string; created: boolean }> = [];
  const errors: Array<{ legacyJobId: string; error: string }> = [];
  for (const j of p.data.jobs) {
    const m = mapLegacyJob(j, ctx.clock.now());
    if ("error" in m) { errors.push(m); continue; }
    const [existing] = await ctx.db.select({ id: automations.id }).from(automations).where(and(eq(automations.userId, userId), eq(automations.legacyJobId, m.legacyJobId)));
    if (existing) { imported.push({ legacyJobId: m.legacyJobId, automationId: existing.id, created: false }); continue; }
    try {
      const input = p.data.tz && !m.input.trigger.tz ? { ...m.input, trigger: { ...m.input.trigger, tz: p.data.tz } } : m.input;
      const { row } = await createAutomation(ctx, userId, input, { ...a, legacyJobId: m.legacyJobId, state: m.done ? "done" : m.paused ? "paused" : "active" });
      imported.push({ legacyJobId: m.legacyJobId, automationId: row.id, created: true });
    } catch (err) {
      // Over the plan limit: keep it, paused, rather than losing the user's job.
      if ((err as { code?: string }).code === "upgrade_required") {
        try {
          const { row } = await createAutomation(ctx, userId, m.input, { ...a, legacyJobId: m.legacyJobId, state: "paused" });
          imported.push({ legacyJobId: m.legacyJobId, automationId: row.id, created: true });
          continue;
        } catch (e2) { errors.push({ legacyJobId: m.legacyJobId, error: String((e2 as Error).message ?? e2) }); continue; }
      }
      errors.push({ legacyJobId: m.legacyJobId, error: String((err as Error).message ?? err) });
    }
  }
  return { imported, errors };
}

export async function automationFromRun(ctx: Ctx, userId: string, raw: unknown, a: AutoActor): Promise<AutomationDto> {
  const p = AutomationFromRunBody.safeParse(raw);
  if (!p.success) throw invalid(p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const b: z.infer<typeof AutomationFromRunBody> = p.data;
  const { dto } = await createAutomation(ctx, userId, {
    name: b.name, kind: "run_spec", trigger: { type: "cron", cron: b.schedule, ...(b.tz ? { tz: b.tz } : {}) }, action: { runSpec: b.runSpec, deliver: "app", silentOk: true },
  }, { ...a, sourceSessionId: b.sourceSessionId ?? a.sessionId ?? null });
  return dto;
}

/** After an email automation is created/resumed: start the Gmail watch (when push is configured). */
export async function afterSave(ctx: Ctx, userId: string, dto: AutomationDto) {
  if (dto.trigger.type === "email" && (dto.trigger.provider ?? "google") === "google") await ensureGmailWatch(ctx, userId).catch(() => false);
}

// ───────────── jobs (reaper.ts adds these lines) ─────────────

export function startAutomationJobs(ctx: Ctx) {
  wireAutomations();
  const w = startAutomationWorker(ctx);
  return w;
}
export async function automationMinutely(ctx: Ctx) {
  await sweepAutomations(ctx);
  await pollDue(ctx);
  await emitTodoDue(ctx);
  await releaseDue(ctx); // quiet hours: held pushes whose release job got lost
  await sweepDevices(ctx); // device triggers: offline / idle
  await sendEventReminders(ctx); // event_reminder pushes for devices without local reminders
}
export async function automationDaily(ctx: Ctx) { await renewGmailWatches(ctx); }
export { automationDto, schedule };

