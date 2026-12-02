// What a time tool call returned, read leniently: the agent tools (lane D, hermes_plugin/{calendar,todos,automations}.py)
// return the control DTOs either bare or wrapped ({event}, {todo}, {automation}, {events}, {slots}, {proposal}), with an
// optional `changeId` for Undo. JSON text results and <untrusted_tool_result> envelopes are already unwrapped by
// parseToolResult (call.result.json); a plain-text JSON result is parsed here as a fallback.
import type { Attendee, AutomationDto, EventDto, FindTimeSlot, PlanDayProposal, TodoDto, ToolCall } from "@hermes/client";
import { unwrapUntrusted } from "@hermes/client";

export const TIME_TOOL_RE = /^(calendar|todo|automation|agent)_[a-z_]+$/;
/** A Calendar / Todos / Automations / Agents (`agent_manage`) agent tool. `todo_list` (and bare `todo`) is upstream's plan tool, never ours; reads are `todo_view`. */
export function isTimeTool(name: string): boolean {
  const n = name.replace(/^mcp_[a-z0-9]+_/, "");
  return n !== "todo_list" && TIME_TOOL_RE.test(n);
}
export const toolName = (c: Pick<ToolCall, "name">) => c.name.replace(/^mcp_[a-z0-9]+_/, "");

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export function resultOf(c: ToolCall): unknown {
  if (c.result?.json !== undefined) return c.result.json;
  const t = c.result?.text?.trim();
  if (!t) return undefined;
  try { return JSON.parse(unwrapUntrusted(t)); } catch { return undefined; }
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/**
 * Agent tools return compact "briefs" (python time_common.event_brief / todo_brief, <= 2 KB): no attendees (just `guests`
 * emails), `video` for conferenceUrl, no syncState, `done` for doneAt, and nulls dropped. Normalise either shape here, at
 * the boundary, to the full DTO the cards are typed against, so no component sees a missing array.
 */
export function asEvent(v: unknown): EventDto | null {
  const o = obj(v);
  if (!o || typeof o.id !== "string" || typeof o.title !== "string" || typeof o.start !== "string" || typeof o.end !== "string") return null;
  const attendees: Attendee[] = Array.isArray(o.attendees)
    ? (o.attendees as unknown[]).filter((a): a is Attendee => !!obj(a) && typeof (a as Attendee).email === "string")
    : Array.isArray(o.guests) ? (o.guests as unknown[]).filter((g): g is string => typeof g === "string").map((email) => ({ email })) : [];
  const status = o.status === "tentative" || o.status === "cancelled" ? o.status : "confirmed";
  const sync = o.syncState ?? o.sync;
  return {
    ...(o as unknown as EventDto),
    attendees,
    calendarId: str(o.calendarId) ?? "",
    provider: (o.provider as EventDto["provider"] | undefined) ?? "vixi",
    providerEventId: str(o.providerEventId), htmlLink: str(o.htmlLink), notes: str(o.notes), location: str(o.location),
    conferenceUrl: str(o.conferenceUrl) ?? str(o.video),
    allDay: o.allDay === true, tz: str(o.tz),
    recurrence: Array.isArray(o.recurrence) ? (o.recurrence as string[]) : null,
    recurringEventId: str(o.recurringEventId), originalStart: str(o.originalStart),
    status, organizer: (obj(o.organizer) as Attendee | null) ?? null,
    myResponse: (str(o.myResponse) as EventDto["myResponse"]) ?? null,
    reminders: Array.isArray(o.reminders) ? (o.reminders as number[]) : null, color: str(o.color),
    source: (o.source as EventDto["source"] | undefined) ?? "agent",
    syncState: (typeof sync === "string" ? sync : "synced") as EventDto["syncState"],
    editable: o.editable !== false, updatedAt: str(o.updatedAt) ?? o.start,
  };
}
export function asTodo(v: unknown): TodoDto | null {
  const o = obj(v);
  if (!o || typeof o.id !== "string" || typeof o.title !== "string" || !("listId" in o)) return null;
  const pri = o.priority === 1 || o.priority === 2 || o.priority === 3 ? o.priority : 0;
  return {
    ...(o as unknown as TodoDto),
    listId: str(o.listId) ?? "", notes: str(o.notes), dueDate: str(o.dueDate) ?? str(o.due), dueAt: str(o.dueAt), plannedFor: str(o.plannedFor),
    scheduledEventId: str(o.scheduledEventId), priority: pri,
    // A brief only says `done`; the time is unknown, "now" keeps the checkbox ticked.
    doneAt: str(o.doneAt) ?? (o.done === true ? new Date().toISOString() : null),
    sortKey: str(o.sortKey) ?? "", parentId: str(o.parentId), recurrence: str(o.recurrence),
    // Who owns it and how its work is going (docs/AGENTS.md §5): briefs say `status` and `result`, and name the agent in `agent`.
    assignee: o.assignee === "vixi" || !!str(o.agentId) || !!str(o.agent) ? "vixi" : "me", agentId: str(o.agentId),
    runStatus: runStatusOf(o.runStatus ?? o.status), runSummary: str(o.runSummary) ?? str(o.result),
    sessionId: str(o.sessionId), automationId: str(o.automationId),
    createdBy: o.createdBy === "user" ? "user" : "agent", carriedOver: o.carriedOver === true,
    syncState: (str(o.syncState) ?? "synced") as TodoDto["syncState"], provider: (o.provider as TodoDto["provider"] | undefined) ?? "vixi",
    updatedAt: str(o.updatedAt) ?? "",
  };
}
const RUN_STATUSES = ["queued", "running", "needs_input", "done", "failed"] as const;
const runStatusOf = (v: unknown): TodoDto["runStatus"] => ((RUN_STATUSES as readonly unknown[]).includes(v) ? (v as TodoDto["runStatus"]) : null);
/** The agent's name a todo brief carries (`agent`), for when the card has no id to look the agent up by. */
export const briefAgentName = (t: TodoDto): string | null => str((t as unknown as { agent?: unknown }).agent);
// Automation briefs carry no trigger/action, so they fail this and the card loads the stored automation instead.
const asAuto = (v: unknown): AutomationDto | null => { const o = obj(v); return o && typeof o.id === "string" && typeof o.name === "string" && obj(o.trigger) && obj(o.action) ? (o as unknown as AutomationDto) : null; };

function pick<T>(r: unknown, key: string, parse: (v: unknown) => T | null): T | null {
  return parse(obj(r)?.[key]) ?? parse(r);
}
function pickList<T>(r: unknown, key: string, parse: (v: unknown) => T | null): T[] {
  const arr = Array.isArray(r) ? r : obj(r)?.[key];
  return Array.isArray(arr) ? arr.map(parse).filter((x): x is T => x !== null) : [];
}

/** What lane D's tools say to draw (hermes_plugin/time_common.py): every result carries `card`. */
export type CardHint =
  | { kind: "event"; id: string; changeId?: string; deleted?: boolean }
  | { kind: "events"; from?: string; to?: string }
  | { kind: "find_time"; durationMin?: number; attendees?: string[] }
  | { kind: "todo"; id: string; changeId?: string; deleted?: boolean }
  | { kind: "todo_suggestions"; ids: string[] }
  | { kind: "todos"; view?: string; listId?: string }
  | { kind: "plan_day"; date?: string }
  | { kind: "automation"; id: string; changeId?: string; deleted?: boolean }
  | { kind: "automations" };
export function cardOf(r: unknown): CardHint | null {
  const c = obj(obj(r)?.card);
  return c && typeof c.kind === "string" ? (c as unknown as CardHint) : null;
}
/** `{ok:false, error}`: the row shows the error, no card. */
export const isErrorResult = (r: unknown): boolean => { const o = obj(r); return !!o && o.ok === false && !!o.error; };
export const changeIdOf = (r: unknown): string | null => {
  const o = obj(r);
  const v = obj(o?.card)?.changeId ?? o?.changeId ?? o?.change_id;
  return typeof v === "string" && v ? v : null;
};
/** An arg by its snake_case name (lane D's tools) or camelCase. */
export function arg(c: Pick<ToolCall, "args">, snake: string): unknown {
  const a = c.args ?? {};
  if (snake in a) return a[snake];
  const camel = snake.replace(/_([a-z])/g, (_, x: string) => x.toUpperCase());
  return a[camel];
}
export const eventOf = (r: unknown) => pick(r, "event", asEvent);
export const eventsOf = (r: unknown) => pickList(r, "events", asEvent);
export const todoOf = (r: unknown) => pick(r, "todo", asTodo);
export const todosOf = (r: unknown) => pickList(r, "todos", asTodo);
export const automationOf = (r: unknown) => pick(r, "automation", asAuto);
export const automationsOf = (r: unknown) => pickList(r, "automations", asAuto);
export function slotsOf(r: unknown): FindTimeSlot[] {
  const arr = Array.isArray(r) ? r : obj(r)?.slots;
  return Array.isArray(arr) ? arr.filter((s): s is FindTimeSlot => !!obj(s) && typeof (s as FindTimeSlot).start === "string" && typeof (s as FindTimeSlot).end === "string") : [];
}
export function proposalOf(r: unknown): PlanDayProposal | null {
  const o = obj(obj(r)?.proposal) ?? obj(r);
  if (!o || !Array.isArray(o.blocks)) return null;
  const blocks = (o.blocks as unknown[]).filter((b): b is PlanDayProposal["blocks"][number] => !!obj(b) && typeof (b as { start?: unknown }).start === "string" && typeof (b as { title?: unknown }).title === "string");
  return { date: typeof o.date === "string" ? o.date : blocks[0]?.start.slice(0, 10) ?? "", blocks, unplaced: Array.isArray(o.unplaced) ? (o.unplaced as string[]) : [] };
}
/** The deleted event a calendar_delete_event result names ({deleted: {...}} or {event}), else what the args said. */
export function deletedOf(c: ToolCall, r: unknown): { id: string; title: string; start?: string; end?: string } | null {
  const o = obj(r);
  const d = obj(o?.deleted) ?? obj(o?.event);
  const a = c.args ?? {};
  const id = (d?.id ?? obj(o?.card)?.id ?? a.id ?? a.event_id) as string | undefined;
  const title = (d?.title ?? a.title) as string | undefined;
  if (!id && !title) return null;
  return { id: id ?? "", title: title ?? "", start: (d?.start as string | undefined) ?? undefined, end: (d?.end as string | undefined) ?? undefined };
}

/** The title of the todo a todo_delete result names ({deleted: {...}} or {todo}), else what the args said. */
export function deletedTodoTitle(c: ToolCall, r: unknown): string {
  const o = obj(r);
  const d = obj(o?.deleted) ?? obj(o?.todo);
  return str(d?.title) ?? str(c.args?.title) ?? "";
}
/** The suggestion ids a todo_suggest result carries (`card.ids`, else `ids` or `suggestions[].id`). */
export function suggestionIdsOf(r: unknown): string[] {
  const o = obj(r);
  const raw = obj(o?.card)?.ids ?? o?.ids ?? (Array.isArray(o?.suggestions) ? (o.suggestions as unknown[]).map((s) => obj(s)?.id) : []);
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && !!x) : [];
}

/** Undo is offered for a day after the call (the server keeps changes 30 days; the chat promise is 24 h). */
export const UNDO_WINDOW_MS = 24 * 3600_000;
export function undoOpen(c: ToolCall, now = Date.now()): boolean {
  const at = c.endedAt ?? c.startedAt;
  return !at || now - at < UNDO_WINDOW_MS;
}

/** Items lane D trimmed from a long list result (`more`: how many were left out to stay under 2 KB). */
export const moreOf = (r: unknown): number => {
  const v = r && typeof r === "object" ? (r as { more?: unknown }).more : undefined;
  return typeof v === "number" && v > 0 ? Math.floor(v) : 0;
};
