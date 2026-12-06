"use client";
// Lists of task rows, shared by the Tasks page, the Today panel in Calendar and an agent's page: the state every such
// list needs (useTasks: one store, one agents list, the open row, the tick-then-fold moment), a titled section with
// drag-to-reorder, the folded "Done" group, the quick-add field, and AgentTasks (one agent's tasks, docs/AGENTS.md §6).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { TodoDto } from "@hermes/client";
import { isAiActive, subtasksByParent } from "../../lib/time-store";
import { getHost } from "../../platform/host";
import { cx, Spinner } from "../ui";
import { Icon } from "../app/icons";
import { useAgents } from "../agents/use-agents";
import { useLocale, useT } from "../i18n/provider";
import { fmtTime } from "../calendar/dates";
import { todayKey, useTime } from "../calendar/use-time";
import { parseTask, type QuickAddDefaults } from "./quick-add";
import { TaskScopeProvider, type TaskScope } from "./task-parts";
import { TaskRow } from "./task-row";
import "./tasks.css";

/** The Tasks page's last view (per device). Written from elsewhere to open the page on a view. */
export const TASKS_VIEW_PREF = "tavix:tasks:view";

const reduced = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** How long a checked row stays (check drawn, text struck, row faded) before it folds away, and how long the fold takes (--t-3 + a frame). */
const LEAVE_HOLD = 520;
const LEAVE_FOLD = 340;
export type Leaving = Record<string, "checked" | "out">;

/** Everything a screen that lists tasks shares. Call it once per screen and hand `scope` to <TaskScopeProvider>. */
export function useTasks() {
  const { store, state } = useTime();
  const { agents, byId } = useAgents();
  const locale = useLocale();
  const t = useT("app.tasks");
  const [today, setToday] = useState(todayKey);
  useEffect(() => {
    const on = () => setToday(todayKey());
    const i = setInterval(on, 60_000);
    document.addEventListener("visibilitychange", on);
    return () => { clearInterval(i); document.removeEventListener("visibilitychange", on); };
  }, []);

  // A row that was just checked stays where it is while its check draws and it folds away; only then does it move to Done.
  const [leaving, setLeaving] = useState<Leaving>({});
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => { const set = timers.current; return () => { for (const i of set) clearTimeout(i); }; }, []);
  /** True right after the person ticked something here (the "all done" moment is theirs, not a sync's). */
  const userChecked = useRef(false);
  const check = useCallback((td: TodoDto, done: boolean) => {
    const later = (ms: number, fn: () => void) => { const i = setTimeout(() => { timers.current.delete(i); fn(); }, ms); timers.current.add(i); };
    // Ticked from the keyboard: when the row has left, the next row's box takes the focus (tick, tick, tick), not the page.
    const li = done ? document.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(td.id)}"]`) : null;
    const heir = li?.contains(document.activeElement) ? (li.nextElementSibling ?? li.previousElementSibling) as HTMLElement | null : null;
    const handFocus = () => { if (heir?.isConnected && (!document.activeElement || document.activeElement === document.body)) heir.querySelector<HTMLElement>('[data-testid="todo-check"], [data-testid="task-open"]')?.focus({ preventScroll: true }); };
    if (done) {
      userChecked.current = true;
      const h = getHost();
      if (h.caps.haptics) h.haptic?.("success");
      if (!reduced()) {
        setLeaving((l) => ({ ...l, [td.id]: "checked" }));
        later(LEAVE_HOLD, () => setLeaving((l) => (l[td.id] ? { ...l, [td.id]: "out" } : l)));
        later(LEAVE_HOLD + LEAVE_FOLD, () => setLeaving(({ [td.id]: _gone, ...rest }) => rest));
      }
      later((reduced() ? 0 : LEAVE_HOLD + LEAVE_FOLD) + 60, handFocus);
    }
    void store.updateTodo(td, { done });
    // A tick is easy to get wrong and the row folds away: the toast puts it back.
    if (done) store.notify({ text: t("completed", { title: td.title }), kind: "info", plain: true, undo: () => {
      setLeaving(({ [td.id]: _back, ...rest }) => rest);
      void store.updateTodo({ ...td, doneAt: td.doneAt ?? new Date().toISOString() }, { done: false });
    } });
  }, [store, t]);

  // One row is open at a time. A click anywhere else closes it (after the click did its own job, so nothing moves under the pointer).
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    if (!openId) return;
    const on = (e: MouseEvent) => { const el = e.target as Element | null; if (el?.isConnected && !el.closest("[data-task-open]")) setOpenId(null); };
    document.addEventListener("click", on);
    return () => document.removeEventListener("click", on);
  }, [openId]);

  const all = useMemo(() => Object.values(state.todos), [state.todos]);
  /** The todos with a just-ticked one still counted as open, so it keeps its place while it leaves. */
  const held = useMemo(() => (Object.keys(leaving).length ? all.map((x) => (leaving[x.id] && x.doneAt ? { ...x, doneAt: null } : x)) : all), [all, leaving]);
  const subs = useMemo(() => subtasksByParent(all), [all]);
  const scope = useMemo<TaskScope>(() => ({ store, agents, byId, lists: state.lists, today }), [store, agents, byId, state.lists, today]);
  const events = state.events;
  const timeOf = useCallback((td: TodoDto): string | null => {
    const ev = td.scheduledEventId ? events[td.scheduledEventId] : null;
    return ev ? fmtTime(Date.parse(ev.start), locale) : null;
  }, [events, locale]);
  const reorder = useCallback((td: TodoDto, prev: TodoDto | null, next: TodoDto | null) => { void store.reorderTodo(td, prev, next); }, [store]);
  return { store, state, agents, byId, today, all, held, subs, scope, leaving, check, userChecked, openId, setOpenId, timeOf, reorder };
}
export type Tasks = ReturnType<typeof useTasks>;

/** One titled group of rows with pointer-drag reordering by the grip (rows shift with transforms; the order is sent on drop). */
export function TaskSection({ id, title, items, tasks, canReorder = true, showDay, onSchedule, aside }: {
  id: string; title: string; items: TodoDto[]; tasks: Tasks;
  /** Off where the order is not the person's (handed-off work, a list sorted by day, finished tasks). */
  canReorder?: boolean; showDay?: boolean; onSchedule?: (t: TodoDto) => void; aside?: ReactNode;
}) {
  const { leaving, check, openId, setOpenId, subs, timeOf, reorder } = tasks;
  const ul = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<{ from: number; to: number; dy: number; h: number } | null>(null);
  const st = useRef<{ from: number; y0: number; mids: number[]; h: number; id: number } | null>(null);
  const live = useRef({ items, drag });
  live.current = { items, drag };
  const start = (e: React.PointerEvent, i: number) => {
    if (e.button !== 0) return;
    const rows = Array.from(ul.current?.children ?? []) as HTMLElement[];
    const rects = rows.map((r) => r.getBoundingClientRect());
    st.current = { from: i, y0: e.clientY, mids: rects.map((r) => r.top + r.height / 2), h: rects[i]?.height ?? 48, id: e.pointerId };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ from: i, to: i, dy: 0, h: st.current.h });
    e.preventDefault();
  };
  const move = (e: React.PointerEvent) => {
    const s = st.current;
    if (!s || s.id !== e.pointerId) return;
    const dy = e.clientY - s.y0;
    const y = s.mids[s.from]! + dy;
    let to = s.from;
    while (to < s.mids.length - 1 && y > s.mids[to + 1]!) to++;
    while (to > 0 && y < s.mids[to - 1]!) to--;
    setDrag({ from: s.from, to, dy, h: s.h });
  };
  const end = () => {
    const s = st.current, d = live.current.drag, list = live.current.items;
    st.current = null;
    setDrag(null);
    if (!s || !d || d.to === d.from) return;
    const rest = list.filter((_, i) => i !== d.from);
    const td = list[d.from]!;
    reorder(td, rest[d.to - 1] ?? null, rest[d.to] ?? null);
  };
  const cancel = () => { st.current = null; setDrag(null); };
  /** The keyboard's way to reorder (Alt + arrow on a row): one place up or down, focus stays on the row. */
  const moveBy = (i: number, dir: -1 | 1) => {
    const to = i + dir;
    if (to < 0 || to >= items.length) return;
    const td = items[i]!;
    const rest = items.filter((_, k) => k !== i);
    reorder(td, rest[to - 1] ?? null, rest[to] ?? null);
    requestAnimationFrame(() => requestAnimationFrame(() => ul.current?.querySelector<HTMLElement>(`[data-task-id="${td.id}"] [data-testid="task-open"]`)?.focus()));
  };
  // The whole section folds with its last row, so the heading does not vanish with a jump.
  const anyLeft = items.some((x) => leaving[x.id] !== "out");
  return (
    <section className="tk-group vx-collapse" data-open={anyLeft} aria-labelledby={`tk-${id}`} data-testid={`task-group-${id}`}>
      <div>
        <h3 id={`tk-${id}`} className="section-title tk-sec">{title}{aside}<span className="tk-count">{items.length}</span></h3>
        <ul ref={ul} className="tk-list vx-stagger" data-dragging={drag ? "" : undefined}>
          {items.map((td, i) => {
            let shift = 0;
            if (drag) {
              if (i === drag.from) shift = drag.dy;
              else if (drag.from < drag.to && i > drag.from && i <= drag.to) shift = -drag.h;
              else if (drag.from > drag.to && i < drag.from && i >= drag.to) shift = drag.h;
            }
            return (
              <TaskRow
                key={td.id} td={td} subtasks={subs.get(td.id)} time={timeOf(td)} showDay={showDay} leaving={leaving[td.id]}
                open={openId === td.id} onOpen={setOpenId} onCheck={check} onSchedule={onSchedule}
                style={drag ? { transform: `translate3d(0, ${shift}px, 0)`, transition: i === drag.from ? "none" : undefined, zIndex: i === drag.from ? 2 : undefined } : undefined}
                lifted={drag?.from === i}
                grip={canReorder && items.length > 1 ? { onPointerDown: (e) => start(e, i), onPointerMove: move, onPointerUp: end, onPointerCancel: cancel } : undefined}
                onMove={canReorder && items.length > 1 ? (dir) => moveBy(i, dir) : undefined}
              />
            );
          })}
        </ul>
      </div>
    </section>
  );
}

/** Finished tasks behind a quiet toggle ("Done today 3 ›"), closed until asked for. */
export function DoneFold({ title, items, tasks, defaultOpen = false }: { title: string; items: TodoDto[]; tasks: Tasks; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const { check, openId, setOpenId, subs } = tasks;
  if (!items.length) return null;
  return (
    <section className="tk-group" data-testid="task-group-done">
      <h3 className="tk-sec tk-sec-toggle">
        <button type="button" className="section-title tk-done-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {title}<span className="tk-count">{items.length}</span><Icon name="chevron-right" className="tk-chev size-3.5" />
        </button>
      </h3>
      <div className="vx-collapse tk-fold" data-open={open} data-settled={open || undefined}>
        <div inert={!open || undefined}>
          <ul className="tk-list">
            {items.map((td) => <TaskRow key={td.id} td={td} subtasks={subs.get(td.id)} open={openId === td.id} onOpen={setOpenId} onCheck={check} />)}
          </ul>
        </div>
      </div>
    </section>
  );
}

/** The add field: one line of plain words ("Call the bank tomorrow !high #Work @Scout"), added the moment Enter is pressed. */
export function QuickAdd({ tasks, defaults, placeholder, label, className, testid = "todo-add", onAdded }: {
  tasks: Tasks; defaults: QuickAddDefaults; placeholder: string; label: string; className?: string; testid?: string;
  /** The task as it was just put in the list (the screen can say where it went when that is not here). */
  onAdded?: (made: TodoDto) => void;
}) {
  const { store, state, agents } = tasks;
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const add = async () => {
    const v = text.trim();
    if (!v || adding) return;
    setAdding(true);
    setText("");
    try {
      const input = await parseTask(store.client, v, state.lists, agents, defaults);
      const had = new Set(Object.keys(store.get().todos));
      void store.addTodo(input);
      const made = Object.values(store.get().todos).find((x) => !had.has(x.id));
      if (made) onAdded?.(made);
    }
    finally { setAdding(false); }
  };
  return (
    <form className={cx("search tk-add", className)} onSubmit={(e) => { e.preventDefault(); void add(); }}>
      <Icon name="plus" />
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label={label} enterKeyHint="done" autoComplete="off" data-testid={testid} />
      {adding && <Spinner className="size-3.5" />}
    </form>
  );
}

const CELEBRATE = "tavix:time-ui:celebrate";
/** The person's choice for the "all done" moment (the Today panel's menu sets it). */
export const readCelebrate = (): boolean => { try { return localStorage.getItem(CELEBRATE) !== "off"; } catch { return true; } };
export const writeCelebrate = (on: boolean): void => { try { localStorage.setItem(CELEBRATE, on ? "on" : "off"); } catch { /* ignore */ } };

/** Counts up each time the person's own tick empties what was open for today (a sync that empties it does not count). */
export function useAllDone(openCount: number, doneCount: number, userChecked: { current: boolean }): number {
  const [party, setParty] = useState(0);
  const prev = useRef(openCount);
  useEffect(() => {
    if (prev.current > 0 && openCount === 0 && userChecked.current && doneCount > 0) setParty((p) => p + 1);
    if (openCount !== prev.current) userChecked.current = false;
    prev.current = openCount;
  }, [openCount, doneCount, userChecked]);
  return party;
}

/** The "all done for today" moment: a short prism burst and one line. Reduced motion: the line only. */
export function AllDone({ text }: { text: string }) {
  const [gone, setGone] = useState(false);
  useEffect(() => { const i = setTimeout(() => setGone(true), 2600); return () => clearTimeout(i); }, []);
  const bits = useMemo(() => reduced() ? [] : Array.from({ length: 16 }, (_, i) => ({ a: (i / 16) * 360 + Math.random() * 14, d: 46 + Math.random() * 40, c: ["var(--p-violet)", "var(--p-sky)", "var(--p-mint)", "var(--p-peach)"][i % 4] })), []);
  if (gone) return null;
  return (
    <div className="tk-alldone" role="status">
      <div className="tk-burst" aria-hidden>{bits.map((b, i) => <span key={i} style={{ ["--a" as string]: `${b.a}deg`, ["--d" as string]: `${b.d}px`, background: b.c }} />)}</div>
      <p className="tk-alldone-text vx-pop"><Icon name="check-circle" className="size-5 text-success" />{text}</p>
    </div>
  );
}

/** Rows shaped like task rows while the first load is on its way. */
export function TaskSkeleton({ rows = 4, label }: { rows?: number; label: string }) {
  return (
    <div className="tk-skel" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => <div key={i} className="tk-skel-row" aria-hidden><span className="skel" /><span className="skel" style={{ width: `${[46, 62, 38, 54, 30][i % 5]}%` }} /></div>)}
    </div>
  );
}

const DAY = 86_400_000;
/** How many finished tasks an agent's list shows, and how far back. */
const RECENT_MAX = 5, RECENT_DAYS = 7;

/**
 * One agent's tasks: a field to give it one, what it has open (waiting for the person first, then failed, working,
 * queued) and what it finished lately. The agent page (components/agents) renders it under its own heading.
 */
export function AgentTasks({ agentId }: { agentId: string }) {
  const t = useT("app.tasks");
  const tasks = useTasks();
  const { store, state, held, byId, today, scope } = tasks;
  const agent = byId(agentId);
  const name = agent?.name ?? t("owner.agent");
  const [error, setError] = useState(false);
  useEffect(() => {
    // Open todos, and the finished ones (for "Finished lately"): cached ones show at once.
    void store.loadTodos().then(() => setError(false), () => setError(true));
    void store.loadDone().catch(() => undefined);
  }, [store]);
  const order = (td: TodoDto) => (td.runStatus === "needs_input" ? 0 : td.runStatus === "failed" ? 1 : td.runStatus === "running" ? 2 : isAiActive(td) ? 3 : 4);
  const mine = useMemo(() => held.filter((x) => x.agentId === agentId && !x.parentId), [held, agentId]);
  const open = useMemo(() => mine.filter((x) => !x.doneAt).sort((a, b) => order(a) - order(b) || (a.sortKey < b.sortKey ? -1 : 1)), [mine]);
  const recent = useMemo(() => {
    const since = Date.now() - RECENT_DAYS * DAY;
    return mine.filter((x) => x.doneAt && Date.parse(x.doneAt) >= since).sort((a, b) => (b.doneAt ?? "").localeCompare(a.doneAt ?? "")).slice(0, RECENT_MAX);
  }, [mine]);
  return (
    <TaskScopeProvider value={scope}>
      <div className="tk-embed" data-testid="agent-tasks">
        <QuickAdd tasks={tasks} defaults={{ plannedFor: today, agentId }} placeholder={t("agent.add", { name })} label={t("agent.add", { name })} testid="agent-task-add" />
        {!state.todosLoaded ? (error ? <p className="tk-quiet" role="alert">{t("loadError")}</p> : <TaskSkeleton rows={2} label={t("loading")} />)
          : open.length === 0 && recent.length === 0 ? <p className="tk-quiet" role="status">{t("agent.empty", { name })}</p>
          : (
            <>
              {open.length > 0 && <TaskSection id={`agent-open-${agentId}`} title={t("agent.open")} items={open} tasks={tasks} canReorder={false} showDay />}
              <DoneFold title={t("agent.recent")} items={recent} tasks={tasks} defaultOpen={open.length === 0} />
            </>
          )}
      </div>
    </TaskScopeProvider>
  );
}
