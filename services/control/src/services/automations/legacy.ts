// Legacy upstream cron jobs (container `cron/jobs.json`, + profiles) → AutomationInput. Pure mapping; the route
// (/internal/instance/automations/import) stores them idempotently on legacy_job_id.
// Mapping: schedule.kind once→at, interval→every, cron→cron; monitor jobs→web_change; deliver origin/telegram/whatsapp
// → action.deliver; "Remind the user: …" prompts without tools → kind reminder.
import { AutomationInput, isValidCron, type AutomationInput as AutomationInputT } from "@hermes/protocol";
import { z } from "zod";

export const LegacyJob = z.object({
  id: z.string().min(1).max(200),
  name: z.string().max(500).nullish(),
  prompt: z.string().max(20_000).nullish(),
  /** Upstream: {kind:"once"|"interval"|"cron", run_at?, minutes?, expr?, display?}, or a plain string ("every 30m", "0 9 * * *", ISO). */
  schedule: z.union([z.string().max(200), z.object({ kind: z.string().max(40).optional(), run_at: z.string().max(60).nullish(), minutes: z.number().nullish(), expr: z.string().max(100).nullish(), display: z.string().max(200).nullish() }).passthrough()]).nullish(),
  schedule_display: z.string().max(200).nullish(),
  deliver: z.string().max(200).nullish(),
  origin: z.object({ platform: z.string().max(40).nullish() }).passthrough().nullish(),
  enabled: z.boolean().nullish(),
  state: z.string().max(40).nullish(),
  paused_at: z.string().max(60).nullish(),
  next_run_at: z.string().max(60).nullish(),
  repeat: z.object({ times: z.number().nullish(), completed: z.number().nullish() }).passthrough().nullish(),
  skills: z.array(z.string().max(120)).max(20).nullish(),
  skill: z.string().max(120).nullish(),
  enabled_toolsets: z.array(z.string()).nullish(),
  model: z.string().max(120).nullish(),
  /** Monitor jobs (upstream `monitor`): url + optional selector/contains. */
  monitor: z.object({ url: z.string().max(2000), selector: z.string().max(500).nullish(), contains: z.string().max(500).nullish(), every_minutes: z.number().nullish() }).passthrough().nullish(),
  monitor_url: z.string().max(2000).nullish(),
  profile: z.string().max(120).nullish(),
  /** Upstream v0.23 per-job missed-run policy (absent = the default for its schedule kind). */
  catch_up: z.boolean().nullish(),
}).passthrough();
export type LegacyJob = z.infer<typeof LegacyJob>;
export const ImportBody = z.object({ jobs: z.array(LegacyJob).max(500), tz: z.string().max(60).optional() });

export interface Mapped { legacyJobId: string; input: AutomationInputT; paused: boolean; done: boolean }
export interface MapError { legacyJobId: string; error: string }

const REMINDER = /^remind the user:\s*/i;

function parseEvery(s: string): number | null {
  const m = /^every\s+(\d+)\s*(m|min|mins|minutes?|h|hr|hours?|d|days?)$/i.exec(s.trim());
  if (!m) return null;
  const n = Number(m[1]); const u = m[2]!.toLowerCase();
  return u.startsWith("h") ? n * 60 : u.startsWith("d") ? n * 1440 : n;
}

function deliverOf(j: LegacyJob): "app" | "telegram" | "whatsapp" | "email" {
  const d = (j.deliver ?? "").trim().toLowerCase();
  const plat = d === "origin" ? (j.origin?.platform ?? "").toLowerCase() : d.split(":")[0]!;
  if (plat === "telegram") return "telegram";
  if (plat === "whatsapp") return "whatsapp";
  if (plat === "email") return "email";
  return "app";
}

/** One legacy job → AutomationInput (validated), or an error string. */
export function mapLegacyJob(j: LegacyJob, nowMs: number): Mapped | MapError {
  const legacyJobId = j.profile ? `${j.profile}:${j.id}` : j.id;
  const sched = j.schedule;
  const kind = typeof sched === "object" && sched ? (sched.kind ?? "").toLowerCase() : "";
  const str = typeof sched === "string" ? sched.trim() : "";
  const monitorUrl = j.monitor?.url ?? j.monitor_url ?? null;
  let trigger: AutomationInputT["trigger"] | null = null;
  if (monitorUrl) {
    const every = j.monitor?.every_minutes ?? (typeof sched === "object" ? sched?.minutes : null) ?? parseEvery(str) ?? 60;
    trigger = { type: "web_change", url: monitorUrl, everyMin: Math.max(5, Math.min(10080, Math.round(Number(every) || 60))), ...(j.monitor?.selector ? { selector: j.monitor.selector } : {}), ...(j.monitor?.contains ? { contains: j.monitor.contains } : {}) };
  } else if (kind === "once" || (str && !Number.isNaN(Date.parse(str)) && /\d{4}-\d{2}-\d{2}/.test(str))) {
    const at = (typeof sched === "object" ? sched?.run_at : str) ?? j.next_run_at;
    if (!at || Number.isNaN(Date.parse(at))) return { legacyJobId, error: "once job without run_at" };
    trigger = { type: "at", at: new Date(Date.parse(at)).toISOString() };
  } else if (kind === "interval" || parseEvery(str) !== null) {
    const m = (typeof sched === "object" ? sched?.minutes : null) ?? parseEvery(str);
    if (!m || m < 1) return { legacyJobId, error: "interval job without minutes" };
    trigger = { type: "every", minutes: Math.round(m), ...(j.next_run_at && !Number.isNaN(Date.parse(j.next_run_at)) ? { startAt: new Date(Date.parse(j.next_run_at)).toISOString() } : {}) };
  } else if (kind === "cron" || isValidCron(str)) {
    const expr = (typeof sched === "object" ? sched?.expr : str) ?? "";
    if (!isValidCron(expr)) return { legacyJobId, error: `bad cron ${expr}` };
    trigger = { type: "cron", cron: expr };
  }
  if (!trigger) return { legacyJobId, error: "unknown schedule" };
  const prompt = (j.prompt ?? "").trim();
  const skills = [...(j.skills ?? []), ...(j.skill ? [j.skill] : [])];
  const isReminder = REMINDER.test(prompt) && !skills.length && !monitorUrl && prompt.length <= 500;
  const name = (j.name ?? "").trim() || (isReminder ? prompt.replace(REMINDER, "") : prompt).slice(0, 80) || "Scheduled task";
  const raw = {
    name: name.slice(0, 120),
    kind: isReminder ? "reminder" : "agent",
    trigger,
    action: {
      ...(isReminder ? { text: prompt.replace(REMINDER, "").slice(0, 1000) || name } : { prompt: prompt || name }),
      ...(skills.length ? { skills } : {}),
      deliver: deliverOf(j),
    },
    ...(j.repeat?.times ? { maxRuns: Math.max(1, Math.round(j.repeat.times)) } : {}),
    ...(typeof j.catch_up === "boolean" ? { catchUp: j.catch_up } : {}),
  };
  const parsed = AutomationInput.safeParse(raw);
  if (!parsed.success) return { legacyJobId, error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 300) };
  const state = (j.state ?? "").toLowerCase();
  const done = state === "completed" || (trigger.type === "at" && Date.parse(trigger.at) < nowMs - 2 * 3600_000);
  const paused = j.enabled === false || !!j.paused_at || state === "paused" || state === "disabled";
  return { legacyJobId, input: parsed.data, paused, done };
}
