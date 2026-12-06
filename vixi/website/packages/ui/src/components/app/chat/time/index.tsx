"use client";
// Cards for the agent's Calendar / Todos / Automations tools, shown under the tool group (tools.tsx) so they stay visible
// when the group folds; TimeToolDetail is the expanded row's detail (tool-details.tsx). docs/TIME.md §7.4.
import { memo, useEffect, useMemo, type ReactNode } from "react";
import type { EventDto, ToolCall } from "@hermes/client";
import { describeTrigger } from "@hermes/client";
import { useLocale, useT } from "../../../i18n/provider";
import { fmtShortDay, fmtTime } from "../../../calendar/dates";
import { AutomationCard, type AutomationVerb, AutomationsListCard, DoneLine, EventCard, EventsListCard, FindTimeCard, PlanDayCard, TodoCard } from "./cards";
import {
  arg, automationOf, automationsOf, cardOf, changeIdOf, moreOf, deletedOf, eventOf, eventsOf, isErrorResult, isTimeTool, proposalOf, resultOf, slotsOf, todoOf, todosOf, toolName,
  type CardHint,
} from "./parse";
import { deletedTodoTitle, suggestionIdsOf } from "./parse";
import { TodoDeletedLine, TodoSuggestionsCard } from "./todo-cards";
import { useTime } from "../../../calendar/use-time";
import { agentCardFor } from "./agent-card";
import "./time-cards.css";

export { isTimeTool } from "./parse";

interface Entry { key: string; node: ReactNode }
type T = (k: string, v?: Record<string, string | number>) => string;

/** Which card a result asks for: lane D's `card.kind` first, else the tool name (older or third-party results). */
function kindOf(n: string, hint: CardHint | null): CardHint["kind"] | null {
  if (hint) return hint.kind;
  if (/^calendar_(create|update|delete)_event$|^calendar_respond$/.test(n)) return "event";
  if (n === "calendar_events") return "events";
  if (n === "calendar_find_time") return "find_time";
  if (/^todo_(add|update|complete|delete)$/.test(n)) return "todo";
  if (n === "todo_suggest") return "todo_suggestions";
  if (n === "todo_view") return "todos";
  if (n === "todo_plan_day") return "plan_day";
  if (n === "automation_list") return "automations";
  if (n.startsWith("automation_") && n !== "automation_test") return "automation";
  return null;
}

/** The card for one finished call, keyed by what it is about (a later call on the same event/todo/automation replaces it). */
function cardFor(c: ToolCall, t: T): Entry | null {
  const n = toolName(c);
  const r = resultOf(c);
  if (isErrorResult(r)) return null;
  const agent = agentCardFor(c.id, r); // `{kind: "agent" | "agents"}` (agent_manage): agent-card.tsx
  if (agent) return agent;
  const hint = cardOf(r);
  const ch = changeIdOf(r);
  switch (kindOf(n, hint)) {
    case "event": {
      const h = hint?.kind === "event" ? hint : null;
      const deleted = !!h?.deleted || n === "calendar_delete_event";
      const verb = n === "calendar_respond" ? "replied" : n === "calendar_update_event" ? "updated" : "created";
      const ev = eventOf(r);
      if (deleted) {
        const d = deletedOf(c, r);
        const id = h?.id ?? d?.id ?? ev?.id ?? "";
        if (ev) return { key: `ev:${ev.id}`, node: <EventCard ev={ev} call={c} changeId={ch} deleted /> };
        if (d?.start && d.end) {
          const gone: EventDto = { id, calendarId: "", provider: "vixi", providerEventId: null, htmlLink: null, title: d.title, notes: null, location: null, conferenceUrl: null, start: d.start, end: d.end, allDay: false, tz: null, recurrence: null, recurringEventId: null, originalStart: null, status: "cancelled", attendees: [], organizer: null, myResponse: null, reminders: null, color: null, source: "agent", syncState: "synced", editable: false, updatedAt: d.start };
          return { key: `ev:${id || d.title}`, node: <EventCard ev={gone} call={c} changeId={ch} deleted /> };
        }
        const title = d?.title || (typeof arg(c, "title") === "string" ? String(arg(c, "title")) : "");
        return { key: `ev:${id || c.id}`, node: <DoneLine text={t("deletedEvent", { title: title || t("anEvent") })} call={c} changeId={ch} /> };
      }
      if (ev) return { key: `ev:${ev.id}`, node: <EventCard ev={ev} call={c} changeId={ch} verb={verb} /> };
      return h?.id ? { key: `ev:${h.id}`, node: <StoredEvent id={h.id} call={c} changeId={ch} verb={verb} /> } : null;
    }
    case "events": return { key: `evs:${c.id}`, node: <EventsListCard events={eventsOf(r)} more={moreOf(r)} /> };
    case "find_time": return { key: `ft:${c.id}`, node: <FindTimeCard call={c} slots={slotsOf(r)} /> };
    case "todo_suggestions": {
      const ids = suggestionIdsOf(r);
      return ids.length ? { key: `sug:${c.id}`, node: <TodoSuggestionsCard ids={ids} /> } : null;
    }
    case "todo": {
      const h = hint?.kind === "todo" ? hint : null;
      if (h?.deleted || n === "todo_delete") return { key: `todo:${h?.id ?? c.id}`, node: <TodoDeletedLine title={deletedTodoTitle(c, r)} call={c} changeId={ch} /> };
      const many = todosOf(r);
      const one = todoOf(r);
      const list = many.length ? many : one ? [one] : [];
      const verb = n === "todo_add" ? "added" : n === "todo_complete" ? "completed" : "updated";
      if (list.length) return { key: `todo:${list.map((x) => x.id).join(",")}`, node: <TodoCard todos={list} call={c} changeId={ch} verb={verb} /> };
      return h?.id ? { key: `todo:${h.id}`, node: <StoredTodo id={h.id} call={c} changeId={ch} verb={verb} /> } : null;
    }
    case "todos": return { key: `todos:${c.id}`, node: <TodoCard todos={todosOf(r)} call={c} changeId={null} verb="list" more={moreOf(r)} /> };
    case "plan_day": {
      const p = proposalOf(r);
      return p ? { key: `plan:${c.id}`, node: <PlanDayCard proposal={p} /> } : null;
    }
    case "automation": {
      const h = hint?.kind === "automation" ? hint : null;
      const a = automationOf(r);
      const id = h?.id ?? a?.id ?? (typeof arg(c, "id") === "string" ? String(arg(c, "id")) : null);
      if (h?.deleted || n === "automation_delete") {
        const name = a?.name ?? (typeof arg(c, "name") === "string" ? String(arg(c, "name")) : null);
        return { key: `auto:${id ?? c.id}`, node: <DoneLine text={t("deletedAutomation", { name: name ?? t("anAutomation") })} call={c} changeId={ch} /> };
      }
      const verb = n === "automation_create" ? "created" : n === "automation_pause" ? "paused" : n === "automation_resume" ? "resumed" : n === "automation_run_now" ? "ran" : n === "automation_cancel" ? "stopped" : "updated";
      if (a) return { key: `auto:${a.id}`, node: <AutomationCard a={a} call={c} changeId={ch} verb={verb} /> };
      return id ? { key: `auto:${id}`, node: <StoredAutomation id={id} call={c} changeId={ch} verb={verb} /> } : null;
    }
    case "automations": {
      const list = automationsOf(r);
      return list.length ? { key: `autos:${c.id}`, node: <AutomationsListCard list={list} more={moreOf(r)} /> } : null;
    }
  }
  return null;
}

// Compact results may name the item without its body: draw it from the shared store, loading it once if needed.
function StoredEvent({ id, call, changeId, verb }: { id: string; call: ToolCall; changeId: string | null; verb: "created" | "updated" | "replied" }) {
  const { store, state } = useTime();
  const ev = state.events[id];
  useEffect(() => { if (!ev) void store.loadEvent(id); }, [store, ev, id]);
  return ev ? <EventCard ev={ev} call={call} changeId={changeId} verb={verb} /> : null;
}
function StoredTodo({ id, call, changeId, verb }: { id: string; call: ToolCall; changeId: string | null; verb: "added" | "updated" | "completed" }) {
  const { store, state } = useTime();
  const todo = state.todos[id];
  useEffect(() => { if (!todo) void store.loadTodos(true).catch((e: unknown) => { console.warn("[time] failed to load todos:", e); }); }, [store, todo]);
  return todo ? <TodoCard todos={[todo]} call={call} changeId={changeId} verb={verb} /> : null;
}
function StoredAutomation({ id, call, changeId, verb }: { id: string; call: ToolCall; changeId: string | null; verb: AutomationVerb }) {
  const { store, state } = useTime();
  const a = state.automations[id];
  useEffect(() => { if (!a) void store.loadAutomations().catch((e: unknown) => { console.warn("[time] failed to load automations:", e); }); }, [store, a]);
  return a ? <AutomationCard a={a} call={call} changeId={changeId} verb={verb} /> : null;
}

/** Cards for the finished time-tool calls of one tool group (at most 6; the last call per item wins). */
export const TimeCards = memo(function TimeCards({ calls }: { calls: ToolCall[] }) {
  const t = useT("app.time.cards");
  const timeCalls = useMemo(() => calls.filter((c) => c.status === "done" && isTimeTool(c.name)), [calls]);
  if (!timeCalls.length) return null;
  const byKey = new Map<string, ReactNode>();
  for (const c of timeCalls) {
    const e = cardFor(c, t);
    if (!e) continue;
    byKey.delete(e.key); // the latest version moves to the end
    byKey.set(e.key, e.node);
  }
  const nodes = [...byKey.entries()].slice(-6);
  if (!nodes.length) return null;
  return <div className="tm-stack" data-testid="time-cards">{nodes.map(([k, n]) => <div key={k} className="contents">{n}</div>)}</div>;
});

/** Expanded row detail for a time tool: a plain summary where the card below does not already say it, else `fallback`. */
export function TimeToolDetail({ call, fallback }: { call: ToolCall; fallback: ReactNode }) {
  const t = useT("app.time.cards");
  const locale = useLocale();
  const n = toolName(call);
  const r = resultOf(call);
  if (n === "automation_test" && r && typeof r === "object") {
    const x = r as { ok?: boolean; nextRuns?: string[]; matches?: Array<{ at: string; text: string }>; error?: string };
    const trig = arg(call, "trigger");
    return (
      <div className="flex flex-col gap-2 text-fs-14">
        {!!trig && typeof trig === "object" && "type" in (trig as object) && <p className="text-muted">{safeDescribe(trig)}</p>}
        {x.error && <p className="text-danger-text">{x.error}</p>}
        {!!x.nextRuns?.length && <ol className="vc-rows max-w-[480px]">{x.nextRuns.slice(0, 5).map((s) => <li key={s} className="vc-row tabular-nums">{fmtShortDay(new Date(s), locale)} · {fmtTime(new Date(s), locale)}</li>)}</ol>}
        {!!x.matches?.length && <ol className="vc-rows max-w-[480px]" aria-label={t("wouldMatch")}>{x.matches.slice(0, 5).map((m) => <li key={m.at + m.text} className="vc-row"><span className="tm-time">{fmtShortDay(new Date(m.at), locale)}</span><span className="vc-row-text">{m.text}</span></li>)}</ol>}
        {!x.error && !x.nextRuns?.length && !x.matches?.length && <p className="text-muted">{t("noMatches")}</p>}
      </div>
    );
  }
  if (n === "calendar_list_calendars" && r) {
    const cals = (Array.isArray(r) ? r : (r as { calendars?: unknown }).calendars) as Array<{ id: string; name: string; color?: string }> | undefined;
    if (Array.isArray(cals) && cals.length) {
      return (
        <ul className="vc-rows max-w-[480px]">
          {cals.map((c) => <li key={c.id} className="vc-row" style={{ ["--tm-color" as string]: c.color ?? "var(--accent)" }}><span className="tm-dot" aria-hidden /><span className="vc-row-text">{c.name}</span></li>)}
        </ul>
      );
    }
  }
  return <>{fallback}</>;
}

function safeDescribe(trig: unknown): string {
  try { return describeTrigger(trig as Parameters<typeof describeTrigger>[0]); } catch { return ""; }
}
