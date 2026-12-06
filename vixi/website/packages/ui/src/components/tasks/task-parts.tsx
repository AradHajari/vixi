"use client";
// Small parts every task surface shares (the Tasks page, the Today panel in Calendar, an agent's tasks, the chat
// cards): who owns a task, what the AI's work on it is doing, how a day reads, and the two building blocks of the
// in-place editor (a fold that lets a menu out once it is open, a text field that grows with its text).
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { TodoDto, TodoListDto, TodoRunStatus, UserAgentDto } from "@hermes/client";
import { cx } from "../ui";
import { Icon } from "../app/icons";
import { useT } from "../i18n/provider";
import { addDays, dayKey, fromDayKey } from "../calendar/dates";
import type { TimeStore } from "../calendar/use-time";
import "./tasks.css";

/** What a list of task rows needs from its screen: one store and one agents list for all rows (never one per row). */
export interface TaskScope {
  store: TimeStore;
  agents: UserAgentDto[];
  byId: (id: string | null | undefined) => UserAgentDto | undefined;
  lists: TodoListDto[];
  /** Local YYYY-MM-DD. */
  today: string;
}
const Ctx = createContext<TaskScope | null>(null);
export const TaskScopeProvider = Ctx.Provider;
export function useTaskScope(): TaskScope {
  const v = useContext(Ctx);
  if (!v) throw new Error("task rows need a TaskScopeProvider");
  return v;
}

// ---------- days ----------

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function dtf(locale: string, o: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const k = `${locale}|${JSON.stringify(o)}`;
  let f = fmtCache.get(k);
  if (!f) { try { f = new Intl.DateTimeFormat(locale, o); } catch { f = new Intl.DateTimeFormat(undefined, o); } fmtCache.set(k, f); }
  return f;
}
/** A day as people say it: Today, Tomorrow, Yesterday, "Friday" inside the coming week, else "Dec 14" (with the year when it is another one). */
export function fmtTaskDay(day: string, today: string, locale: string, t: (k: string) => string): string {
  if (day === today) return t("day.today");
  const d = fromDayKey(day), now = fromDayKey(today);
  if (day === dayKey(addDays(now, 1))) return t("day.tomorrow");
  if (day === dayKey(addDays(now, -1))) return t("day.yesterday");
  if (day > today && day <= dayKey(addDays(now, 6))) return dtf(locale, { weekday: "long" }).format(d);
  return dtf(locale, { month: "short", day: "numeric", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) }).format(d);
}
/** The Monday after `today` ("Next week"). */
export function nextWeek(today: string): string {
  const d = fromDayKey(today);
  return dayKey(addDays(d, ((8 - d.getDay()) % 7) || 7));
}

// ---------- repeat ----------

export const REPEATS = ["none", "daily", "weekdays", "weekly", "monthly", "yearly"] as const;
export type Repeat = (typeof REPEATS)[number] | "custom";
const RRULES: Record<Exclude<Repeat, "none" | "custom">, string> = {
  daily: "FREQ=DAILY", weekdays: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", weekly: "FREQ=WEEKLY", monthly: "FREQ=MONTHLY", yearly: "FREQ=YEARLY",
};
/** The preset a todo's RRULE is (a rule from a synced list that is none of them reads "Custom" and is left alone). */
export function repeatOf(rule: string | null | undefined): Repeat {
  const r = (rule ?? "").trim().replace(/^RRULE:/i, "").toUpperCase();
  if (!r) return "none";
  const parts = new Map(r.split(";").map((p) => p.split("=") as [string, string]));
  const only = (...keys: string[]) => [...parts.keys()].every((k) => keys.includes(k) || (k === "INTERVAL" && parts.get(k) === "1"));
  const freq = parts.get("FREQ");
  if (freq === "DAILY" && only("FREQ")) return "daily";
  if (freq === "WEEKLY" && only("FREQ", "BYDAY") && parts.get("BYDAY")?.split(",").sort().join(",") === "FR,MO,TH,TU,WE") return "weekdays";
  if (freq === "WEEKLY" && only("FREQ")) return "weekly";
  if (freq === "MONTHLY" && only("FREQ")) return "monthly";
  if (freq === "YEARLY" && only("FREQ")) return "yearly";
  return "custom";
}
export const rruleOf = (r: Exclude<Repeat, "custom">): string | null => (r === "none" ? null : RRULES[r]);

// ---------- owner ----------

/** Who owns a task: the person, the main Vixi, or one of their agents (gone agents read as Vixi). */
export function ownerOf(td: Pick<TodoDto, "assignee" | "agentId">, byId: TaskScope["byId"]): { kind: "me" } | { kind: "vixi" } | { kind: "agent"; agent: UserAgentDto } {
  if (td.assignee !== "vixi") return { kind: "me" };
  const agent = byId(td.agentId);
  return agent ? { kind: "agent", agent } : { kind: "vixi" };
}

/** The owner as a small chip: the agent's emoji and name, or Vixi's spark. Nothing for the person's own tasks. */
export function OwnerChip({ td, byId, className }: { td: Pick<TodoDto, "assignee" | "agentId">; byId: TaskScope["byId"]; className?: string }) {
  const t = useT("app.tasks");
  const o = ownerOf(td, byId);
  if (o.kind === "me") return null;
  return (
    <span className={cx("badge tk-owner", className)} data-testid="task-owner">
      {o.kind === "agent" ? <span className="tk-emoji" aria-hidden>{o.agent.emoji}</span> : <Icon name="sparkle" className="size-3" />}
      <span className="sr-only">{t("owner.label")}: </span><span className="tk-owner-name">{o.kind === "agent" ? o.agent.name : t("owner.vixi")}</span>
    </span>
  );
}

const RUN_BADGE: Record<TodoRunStatus, string> = { queued: "", running: "badge-accent", needs_input: "badge-warn", failed: "badge-danger", done: "badge-success" };
/**
 * What the AI's work on a task is doing, as a badge. A queued task says why it waits when that is known: its agent is
 * paused, today's limit is used up, or it is planned for a later day.
 */
export function RunBadge({ td, agent, today, dayText }: { td: Pick<TodoDto, "runStatus" | "plannedFor">; agent?: UserAgentDto; today: string; dayText?: (day: string) => string }) {
  const t = useT("app.tasks");
  const s = td.runStatus;
  if (!s) return null;
  let label = t(`status.${s}`);
  if (s === "queued") {
    if (agent?.state === "paused") label = t("status.paused");
    else if (agent?.capReached) label = t("status.capped");
    else if (td.plannedFor && td.plannedFor > today && dayText) label = t("status.starts", { day: dayText(td.plannedFor) });
  }
  return (
    <span className={cx("badge", RUN_BADGE[s])} data-status={s} data-testid="task-status">
      {s === "running" ? <span className="dot tk-live" aria-hidden /> : s === "done" ? <Icon name="check" className="size-3" strokeWidth={2.4} /> : null}
      {label}
    </span>
  );
}

// ---------- editor building blocks ----------

/**
 * Height that opens and closes (`.vx-collapse`). Its content is only mounted while open or closing, and once it is fully
 * open it stops clipping, so a menu opened inside it can leave its box.
 */
export function Fold({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (open) {
      setMounted(true);
      // Two frames: the closed layout has to be painted once before the height can animate from it.
      let r2 = 0;
      const r1 = requestAnimationFrame(() => { r2 = requestAnimationFrame(() => setShown(true)); });
      const i = setTimeout(() => setSettled(true), 360);
      return () => { cancelAnimationFrame(r1); cancelAnimationFrame(r2); clearTimeout(i); };
    }
    setShown(false);
    setSettled(false);
    const i = setTimeout(() => setMounted(false), 340);
    return () => clearTimeout(i);
  }, [open]);
  if (!mounted && !open) return null;
  const on = open && shown;
  return (
    <div className={cx("vx-collapse tk-fold", className)} data-open={on} data-settled={(on && settled) || undefined}>
      <div inert={!open || undefined}>{children}</div>
    </div>
  );
}

/**
 * A text field that is as tall as its text (the title and the notes of an open task). Saves on blur, on Enter (single
 * line) or ⌘Enter (notes), and when it goes away; an emptied title is put back.
 */
export function AutoText({ value, onCommit, onEnter, label, placeholder, className, multiline = false, autoFocus = false, maxLength, required = false }: {
  value: string; onCommit: (v: string) => void; onEnter?: () => void; label: string; placeholder?: string; className?: string;
  multiline?: boolean; autoFocus?: boolean; maxLength?: number; required?: boolean;
}) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  const live = useRef({ v, value, onCommit });
  live.current = { v, value, onCommit };
  // The server's value wins while the field is not being typed in (an edit made elsewhere, a rollback).
  useEffect(() => { if (document.activeElement !== ref.current) setV(value); }, [value]);
  useLayoutEffect(() => { const el = ref.current; if (!el) return; el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; }, [v]);
  useEffect(() => {
    if (!autoFocus) return;
    const el = ref.current;
    if (!el || !matchMedia("(pointer: fine)").matches) return; // on touch a tap opens the editor, not the keyboard
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus]);
  const clean = (x: string) => (multiline ? x.replace(/\s+$/, "") : x.replace(/\s*\n\s*/g, " ").trim());
  const commit = () => {
    const c = live.current;
    const next = clean(c.v);
    if (required && !next) { setV(c.value); return; }
    if (next !== c.value) c.onCommit(next);
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => () => { const c = live.current; const next = clean(c.v); if ((next || !required) && next !== c.value) c.onCommit(next); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <textarea
      ref={ref} rows={1} value={v} aria-label={label} placeholder={placeholder} maxLength={maxLength} className={cx("tk-input", className)}
      onChange={(e) => setV(multiline ? e.target.value : e.target.value.replace(/\n/g, " "))}
      onBlur={() => commitRef.current()}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); commitRef.current(); onEnter?.(); }
      }}
    />
  );
}
