// Quick add: "Dinner with Sam Fri 7pm at Nora" → draft event; "Call bank tomorrow !high" → draft todo. Local chrono-node
// parse with a small todo-vs-event heuristic (no model call; the UI shows the draft before saving).
import { type EventInput, QuickParseBody, type QuickParseResult, type TodoInput } from "@hermes/protocol";
import * as chronoMod from "chrono-node";
import type { Ctx } from "../../context";
import { parse } from "../../lib/validate";
import { getTimeSettings, userTz } from "./settings";
import { localDate, offsetMin, validTz } from "./tz";

const chrono = ((chronoMod as unknown as { parse?: unknown }).parse ? chronoMod : (chronoMod as unknown as { default: typeof chronoMod }).default) as typeof chronoMod;

const EVENT_WORDS = /\b(meeting|meet|lunch|dinner|breakfast|coffee|drinks|call with|sync|standup|stand-up|interview|appointment|appt|dentist|doctor|party|class|lecture|session|flight|game|date|wedding|birthday|concert|workshop|webinar|1:1|one on one|catch up|catch-up)\b/i;
const TODO_VERBS = /^(todo|to do|task|buy|get|pick up|call|email|text|message|pay|send|submit|finish|fix|write|review|book|order|clean|renew|cancel|check|remember to|remind me to|reply|read|prepare|update|file|schedule|follow up)\b/i;
const PRIORITY: Record<string, 0 | 1 | 2 | 3> = { "!low": 1, "!med": 2, "!medium": 2, "!high": 3, "!!": 3, "!urgent": 3 };
const DAYS: Record<string, string> = { monday: "MO", tuesday: "TU", wednesday: "WE", thursday: "TH", friday: "FR", saturday: "SA", sunday: "SU", mon: "MO", tue: "TU", wed: "WE", thu: "TH", fri: "FR", sat: "SA", sun: "SU" };

export function quickParse(text: string, nowMs: number, tz: string, defaultMin: number): QuickParseResult {
  let s = ` ${text.trim()} `;
  let priority: 0 | 1 | 2 | 3 | undefined;
  for (const [k, v] of Object.entries(PRIORITY)) if (s.toLowerCase().includes(` ${k} `)) { priority = v; s = s.replace(new RegExp(` ${k.replace(/[!]/g, "\\!")} `, "i"), " "); }
  const tag = / #([\p{L}\d_-]+)/u.exec(s);
  if (tag) s = s.replace(tag[0], " ");
  // Duration ("for 45 min", "for 2 hours", "for 1.5h").
  let durationMin: number | undefined;
  const dm = /\bfor (\d+(?:\.\d+)?)\s*(m|min|mins|minutes|h|hr|hrs|hour|hours)\b/i.exec(s);
  if (dm) { durationMin = Math.round(Number(dm[1]) * (/^h/i.test(dm[2]!) ? 60 : 1)); s = s.replace(dm[0], " "); }
  // Recurrence ("every Monday", "every day", "weekly").
  let recurrence: string[] | undefined;
  const ev = /\bevery (day|weekday|week|month|year|(?:mon|tues|wednes|thurs|fri|satur|sun)day|mon|tue|wed|thu|fri|sat|sun)\b|\b(daily|weekly|monthly|yearly)\b/i.exec(s);
  if (ev) {
    const w = (ev[1] ?? ev[2] ?? "").toLowerCase();
    recurrence = [w === "day" || w === "daily" ? "RRULE:FREQ=DAILY" : w === "weekday" ? "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" : w === "week" || w === "weekly" ? "RRULE:FREQ=WEEKLY"
      : w === "month" || w === "monthly" ? "RRULE:FREQ=MONTHLY" : w === "year" || w === "yearly" ? "RRULE:FREQ=YEARLY" : `RRULE:FREQ=WEEKLY;BYDAY=${DAYS[w]}`];
    // Keep the weekday for chrono so the first occurrence lands on it.
    s = s.replace(ev[0], DAYS[w] ? ` ${w} ` : " ");
  }
  const ref = { instant: new Date(nowMs), timezone: offsetMin(nowMs, tz) };
  const results = chrono.parse(s, ref, { forwardDate: true });
  const r = results[0];
  let title = s;
  if (r) title = title.slice(0, r.index) + " " + title.slice(r.index + r.text.length);
  // Location: trailing "at <Place>" / "@ Place" after the date text is removed.
  let location: string | undefined;
  const lm = /\s(?:at|@)\s+([A-Z0-9][^,]*?)\s*$/.exec(title.replace(/\s+/g, " ").trimEnd() + " ");
  if (lm && !/^\d/.test(lm[1]!)) { location = lm[1]!.trim(); title = title.replace(/\s+/g, " ").trimEnd().slice(0, -lm[0].trimEnd().length); }
  title = title.replace(/\s+/g, " ").replace(/\s+(on|at|from)\s*$/i, "").trim() || text.trim();
  const hasTime = !!r && (r.start.isCertain("hour") || !!r.end);
  const eventy = EVENT_WORDS.test(text) || !!location || (hasTime && !TODO_VERBS.test(title)) || !!recurrence && hasTime;
  const todoy = TODO_VERBS.test(title) || priority !== undefined || !!tag;
  const kind: "event" | "todo" = eventy && !(todoy && !EVENT_WORDS.test(text) && !location) ? "event" : "todo";
  if (kind === "todo") {
    const todo: TodoInput = { title: title.replace(/^(todo|to do|task|remember to|remind me to)\s*:?\s*/i, "") || title };
    if (r) {
      const d = r.start.date();
      if (r.start.isCertain("hour")) todo.dueAt = d.toISOString();
      todo.dueDate = localDate(d.getTime(), tz);
    }
    if (priority !== undefined) todo.priority = priority;
    return { kind, todo, confidence: r || todoy ? 0.8 : 0.5 };
  }
  const event: EventInput = { title, tz };
  if (r && !r.start.isCertain("hour") && !r.end) {
    event.allDay = true;
    event.startDate = localDate(r.start.date().getTime(), tz);
  } else if (r) {
    const st = r.start.date();
    event.start = st.toISOString();
    event.end = r.end ? r.end.date().toISOString() : new Date(st.getTime() + (durationMin ?? defaultMin) * 60_000).toISOString();
    if (r.end && r.end.date() <= st) event.end = new Date(st.getTime() + (durationMin ?? defaultMin) * 60_000).toISOString();
  } else {
    // No date at all: next full hour today.
    const st = Math.ceil((nowMs + 60_000) / 3_600_000) * 3_600_000;
    event.start = new Date(st).toISOString();
    event.end = new Date(st + (durationMin ?? defaultMin) * 60_000).toISOString();
  }
  if (location) event.location = location;
  if (recurrence) event.recurrence = recurrence;
  return { kind, event, confidence: r ? (hasTime ? 0.9 : 0.75) : 0.4 };
}

export async function parseQuickAdd(ctx: Ctx, userId: string, body: unknown): Promise<QuickParseResult> {
  const b = parse(QuickParseBody, body);
  const tz = validTz(b.tz ?? (await userTz(ctx, userId)));
  const settings = await getTimeSettings(ctx, userId);
  return quickParse(b.text, b.now ? Date.parse(b.now) : ctx.clock.now(), tz, settings.defaultDurationMin);
}
