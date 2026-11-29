"use client";
// Today: the daily todo list inside Calendar (right panel on desktop, full screen on phones via the Today/Calendar switch).
// Sections Overdue / Today / Vixi is working on / Anytime / Done today. Natural-language add ("Call bank tomorrow 3pm
// !high #Work"), a springy check with a light haptic and a strike-through, the "all done" moment (off under reduced
// motion or in the panel menu), drag to reorder (grip), drag to the calendar to time-block (desktop), swipe on touch
// (right = done, left = time-block), Plan my day (ghost blocks on the calendar), list switcher, carried-over chip.
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { TodoDto, TodoInput, TodoListDto } from "@hermes/protocol";
import { todaySections, type TodoSection } from "../../lib/time-store";
import { errorMessage } from "../../lib/hermes";
import { getHost } from "../../platform/host";
import Link from "../../platform/router";
import { cx, Empty, Spinner } from "../ui";
import { Icon } from "../app/icons";
import { MenuPopover } from "../app/chat/permission-menu";
import { useT, useLocale } from "../i18n/provider";
import { dayKey, fmtLongDay, fmtShortDay, fmtTime, fromDayKey } from "../calendar/dates";
import { TODO_MIME } from "../calendar/time-grid";
import { todayKey, useTime } from "../calendar/use-time";
import "./today.css";

const PREF = "tavix:time-ui:celebrate";
const readPref = () => { try { return localStorage.getItem(PREF) !== "off"; } catch { return true; } };
const reduced = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Natural-language add → TodoInput (server parser; a local fallback keeps the row instant when it is slow or offline). */
async function parseTodo(client: ReturnType<typeof useTime>["store"]["client"], text: string, lists: TodoListDto[], today: string): Promise<TodoInput> {
  let title = text.trim();
  let priority: TodoInput["priority"] | undefined;
  let listId: string | undefined;
  title = title.replace(/\s!(high|urgent|1)\b/i, () => { priority = 3; return ""; }).replace(/\s!(med|medium|2)\b/i, () => { priority = 2; return ""; });
  title = title.replace(/\s#(\w+)/, (_m, name: string) => { listId = lists.find((l) => l.name.toLowerCase() === name.toLowerCase())?.id; return listId ? "" : _m; });
  const base: TodoInput = { title: title.trim() || text.trim(), ...(priority ? { priority } : {}), ...(listId ? { listId } : {}) };
  try {
    const r = await Promise.race([client.time.parse(title, Intl.DateTimeFormat().resolvedOptions().timeZone, new Date().toISOString()), new Promise<null>((res) => setTimeout(() => res(null), 1500))]);
    if (r?.kind === "event" && r.event?.start) return { ...base, title: r.event.title || base.title, dueDate: dayKey(new Date(r.event.start)), dueAt: r.event.start };
    if (r?.kind === "todo" && r.todo) return { ...base, title: r.todo.title || base.title, ...(r.todo.dueDate ? { dueDate: r.todo.dueDate } : { plannedFor: today }), ...(r.todo.dueAt ? { dueAt: r.todo.dueAt } : {}) };
  } catch { /* offline: keep the plain title */ }
  return { ...base, plannedFor: today };
}

/** How long a checked row stays (check drawn, text struck, row faded) before it folds away, and how long the fold takes (--t-3 + a frame). */
const LEAVE_HOLD = 520;
const LEAVE_FOLD = 340;
type Leaving = Record<string, "checked" | "out">;

export function TodayPanel({ onPlanDay, onSchedule, full = false, onClose }: {
  /** Plan my day answered: show these as ghost blocks. */
  onPlanDay: (date: string) => Promise<void>;
  /** Time-block a todo at the next free slot (swipe left / the clock button). */
  onSchedule: (t: TodoDto) => void;
  full?: boolean;
  onClose?: () => void;
}) {
  const t = useT("app.time.today");
  const locale = useLocale();
  const { store, state } = useTime();
  const [today, setToday] = useState(todayKey);
  useEffect(() => {
    const on = () => setToday(todayKey());
    const i = setInterval(on, 60_000);
    document.addEventListener("visibilitychange", on);
    return () => { clearInterval(i); document.removeEventListener("visibilitychange", on); };
  }, []);
  useEffect(() => { void store.loadTodos().catch(() => undefined); }, [store]);
  const [listId, setListId] = useState<string | null>(null);
  // A row that was just checked stays where it is while its check draws and it folds away; only then does it move to Done.
  const [leaving, setLeaving] = useState<Leaving>({});
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => () => { for (const i of timers.current) clearTimeout(i); }, []);
  const later = (ms: number, fn: () => void) => { const i = setTimeout(() => { timers.current.delete(i); fn(); }, ms); timers.current.add(i); };
  const all = useMemo(() => Object.values(state.todos), [state.todos]);
  const sec = useMemo(() => todaySections(all.map((x) => (leaving[x.id] && x.doneAt ? { ...x, doneAt: null } : x)), today, listId), [all, today, listId, leaving]);
  const [doneOpen, setDoneOpen] = useState(false);
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [celebrate, setCelebrate] = useState(readPref);
  const [party, setParty] = useState(0);
  const [menu, setMenu] = useState(false);
  const menuRoot = useRef<HTMLDivElement>(null);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const closeMenu = useMemo(() => (o?: { refocus?: boolean }) => { setMenu(false); if (o?.refocus) menuBtn.current?.focus(); }, []);
  const openCount = sec.overdue.length + sec.today.length;
  const prevOpen = useRef(openCount);
  const userChecked = useRef(false);
  useEffect(() => {
    if (prevOpen.current > 0 && openCount === 0 && userChecked.current && sec.done.length > 0) setParty((p) => p + 1);
    if (openCount !== prevOpen.current) userChecked.current = false;
    prevOpen.current = openCount;
  }, [openCount, sec.done.length]);

  const check = (td: TodoDto, done: boolean) => {
    if (done) {
      userChecked.current = true;
      const h = getHost();
      if (h.caps.haptics) h.haptic?.("success");
      if (!reduced()) {
        setLeaving((l) => ({ ...l, [td.id]: "checked" }));
        later(LEAVE_HOLD, () => setLeaving((l) => (l[td.id] ? { ...l, [td.id]: "out" } : l)));
        later(LEAVE_HOLD + LEAVE_FOLD, () => setLeaving(({ [td.id]: _gone, ...rest }) => rest));
      }
    }
    void store.updateTodo(td, { done });
  };
  const add = async () => {
    const v = text.trim();
    if (!v || adding) return;
    setAdding(true);
    setText("");
    try {
      const input = await parseTodo(store.client, v, state.lists, today);
      void store.addTodo(listId && !input.listId ? { ...input, listId } : input);
    } finally { setAdding(false); }
  };
  const plan = async () => {
    setPlanning(true);
    try { await onPlanDay(today); } catch (e) { store.notify({ text: errorMessage(e), kind: "error" }); } finally { setPlanning(false); }
  };
  const eventTime = (td: TodoDto) => {
    const ev = td.scheduledEventId ? state.events[td.scheduledEventId] : null;
    if (ev) return fmtTime(Date.parse(ev.start), locale);
    return td.dueAt ? fmtTime(Date.parse(td.dueAt), locale) : null;
  };
  const lists = state.lists.filter((l) => l.visible !== false);
  // The list dot on each row only says something when there is more than one list.
  const listOf = useMemo(() => new Map(state.lists.filter((l) => l.visible !== false).length > 1 ? state.lists.map((l) => [l.id, l]) : []), [state.lists]);
  const empty = !sec.overdue.length && !sec.today.length && !sec.vixi.length && !sec.anytime.length;
  const day = fromDayKey(today);

  return (
    <section className="td-panel" data-full={full || undefined} aria-label={t("label")}>
      <header className="td-head">
        <div className="min-w-0 flex-1">
          <h2 className="td-title">{t("title")}</h2>
          <p className="td-date">{full ? fmtLongDay(day, locale) : fmtShortDay(day, locale)}</p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void plan()} disabled={planning || (!sec.today.length && !sec.overdue.length)} data-testid="plan-day">
          {planning ? <Spinner className="size-3.5" /> : <Icon name="sparkle" className="size-3.5" />}{t("planDay")}
        </button>
        <div ref={menuRoot} className="relative">
          <button ref={menuBtn} type="button" className="icon-btn" aria-haspopup="menu" aria-expanded={menu} aria-label={t("menu")} title={t("menu")} onClick={() => setMenu((m) => !m)}><Icon name="more" /></button>
          <MenuPopover open={menu} onClose={closeMenu} anchor={menuRoot} label={t("menu")} align="end" className="td-menu">
            <button type="button" role="menuitemcheckbox" aria-checked={celebrate} tabIndex={-1} className="menu-item" onClick={() => { const v = !celebrate; setCelebrate(v); try { localStorage.setItem(PREF, v ? "on" : "off"); } catch { /* ignore */ } setMenu(false); }}>
              <Icon name="sparkle" />{t("celebrate")}
              {celebrate && <Icon name="check" className="menu-check" />}
            </button>
            <Link href="/app/settings#calendar" role="menuitem" tabIndex={-1} className="menu-item" onClick={() => setMenu(false)}><Icon name="sliders" />{t("settings")}</Link>
          </MenuPopover>
        </div>
        {onClose && <button type="button" className="icon-btn max-[1279px]:hidden" onClick={onClose} aria-label={t("hide")} title={t("hide")}><Icon name="sidebar" className="-scale-x-100" /></button>}
      </header>

      {lists.length > 1 && (
        <div className="td-lists" role="radiogroup" aria-label={t("lists")}>
          <button type="button" role="radio" aria-checked={!listId} className="chip chip-filter" onClick={() => setListId(null)}>{t("allLists")}</button>
          {lists.map((l) => (
            <button key={l.id} type="button" role="radio" aria-checked={listId === l.id} className="chip chip-filter" title={providerName(l.provider) || undefined} onClick={() => setListId(l.id)}>
              <span className="dot" style={{ color: l.color ?? "var(--muted)" }} aria-hidden />{l.name}
            </button>
          ))}
        </div>
      )}

      <form className="search td-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <Icon name="plus" />
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={t("addPlaceholder")} aria-label={t("add")} enterKeyHint="done" data-testid="todo-add" />
        {adding && <Spinner className="size-3.5" />}
      </form>

      <div className="td-scroll">
        {empty && !sec.done.length && (
          <div className="vx-fade" role="status">
            <Empty icon={<Icon name="check-circle" className="size-6" strokeWidth={1.6} />} title={t("emptyTitle")}>{t("emptyBody")}</Empty>
          </div>
        )}
        {(["overdue", "today", "vixi", "anytime"] as TodoSection[]).map((k) => sec[k].length > 0 && (
          <TodoGroup key={k} id={k} title={t(`sections.${k}`)} items={sec[k]} listOf={listOf} timeOf={eventTime} t={t} today={today} leaving={leaving}
            onCheck={check} onSchedule={onSchedule} onDelete={(td) => void store.deleteTodo(td)} onReorder={(td, prev, next) => void store.reorderTodo(td, prev, next)} />
        ))}
        {sec.done.length > 0 && (
          <div className="td-group">
            <h3 className="td-sec">
              <button type="button" className="section-title td-done-toggle" aria-expanded={doneOpen} onClick={() => setDoneOpen((o) => !o)}>
                {t("sections.done")}<span className="td-count">{sec.done.length}</span><Icon name="chevron-right" className="td-chev size-3.5" />
              </button>
            </h3>
            <div className="vx-collapse" data-open={doneOpen}>
              <div inert={!doneOpen || undefined}>
                <ul className="td-list">
                  {sec.done.map((td) => <TodoRow key={td.id} td={td} list={listOf.get(td.listId)} time={null} today={today} t={t} onCheck={check} onSchedule={onSchedule} onDelete={(x) => void store.deleteTodo(x)} />)}
                </ul>
              </div>
            </div>
          </div>
        )}
        {celebrate && party > 0 && <AllDone key={party} t={t} />}
      </div>
    </section>
  );
}

function providerName(p: string): string { return p === "todoist" ? "Todoist" : p === "google_tasks" ? "Google" : p === "ms_todo" ? "To Do" : p === "caldav" ? "iCloud" : ""; }

/** One section with pointer-drag reordering by the grip (rows shift with transforms; the order is sent on drop). */
function TodoGroup({ id, title, items, listOf, timeOf, t, today, leaving, onCheck, onSchedule, onDelete, onReorder }: {
  id: string; title: string; items: TodoDto[]; today: string; leaving: Leaving; listOf: Map<string, TodoListDto>; timeOf: (t: TodoDto) => string | null; t: (k: string, v?: Record<string, string | number>) => string;
  onCheck: (t: TodoDto, done: boolean) => void; onSchedule: (t: TodoDto) => void; onDelete: (t: TodoDto) => void; onReorder: (t: TodoDto, prev: TodoDto | null, next: TodoDto | null) => void;
}) {
  const ul = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<{ from: number; to: number; dy: number; h: number } | null>(null);
  const st = useRef<{ from: number; y0: number; mids: number[]; h: number; id: number } | null>(null);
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
    const s = st.current, d = drag;
    st.current = null;
    setDrag(null);
    if (!s || !d || d.to === d.from) return;
    const rest = items.filter((_, i) => i !== d.from);
    const td = items[d.from]!;
    onReorder(td, rest[d.to - 1] ?? null, rest[d.to] ?? null);
  };
  // The whole section folds with its last row, so the heading does not vanish with a jump.
  const anyLeft = items.some((x) => leaving[x.id] !== "out");
  return (
    <div className="td-group vx-collapse" data-open={anyLeft} aria-labelledby={`td-${id}`}>
      <div>
        <h3 id={`td-${id}`} className="section-title td-sec">{title}<span className="td-count">{items.length}</span></h3>
        <ul ref={ul} className="td-list vx-stagger" data-dragging={drag ? "" : undefined}>
          {items.map((td, i) => {
            let shift = 0;
            if (drag) {
              if (i === drag.from) shift = drag.dy;
              else if (drag.from < drag.to && i > drag.from && i <= drag.to) shift = -drag.h;
              else if (drag.from > drag.to && i < drag.from && i >= drag.to) shift = drag.h;
            }
            return (
              <TodoRow
                key={td.id} td={td} list={listOf.get(td.listId)} time={timeOf(td)} today={today} t={t} onCheck={onCheck} onSchedule={onSchedule} onDelete={onDelete} leaving={leaving[td.id]}
                style={drag ? { transform: `translate3d(0, ${shift}px, 0)`, transition: i === drag.from ? "none" : undefined, zIndex: i === drag.from ? 2 : undefined } : undefined}
                lifted={drag?.from === i}
                grip={id !== "vixi" ? { onPointerDown: (e) => start(e, i), onPointerMove: move, onPointerUp: end, onPointerCancel: () => { st.current = null; setDrag(null); } } : undefined}
              />
            );
          })}
        </ul>
      </div>
    </div>
  );
}

const TodoRow = memo(function TodoRow({ td, list, time, today, t, onCheck, onSchedule, onDelete, style, lifted, grip, leaving }: {
  td: TodoDto; list?: TodoListDto; time: string | null; today: string; leaving?: "checked" | "out"; t: (k: string, v?: Record<string, string | number>) => string;
  onCheck: (t: TodoDto, done: boolean) => void; onSchedule: (t: TodoDto) => void; onDelete: (t: TodoDto) => void;
  style?: CSSProperties; lifted?: boolean;
  grip?: { onPointerDown: (e: React.PointerEvent) => void; onPointerMove: (e: React.PointerEvent) => void; onPointerUp: () => void; onPointerCancel: () => void };
}) {
  const locale = useLocale();
  const done = !!td.doneAt || !!leaving;
  const late = !done && !!td.dueDate && td.dueDate < today;
  const vixi = td.assignee === "vixi" && !!td.runStatus && td.runStatus !== "done";
  const row = useRef<HTMLLIElement>(null);
  const sw = useRef<{ x0: number; y0: number; dx: number; id: number; on: boolean } | null>(null);
  const [swipe, setSwipe] = useState(0);
  // Touch swipe: right completes, left time-blocks. Vertical movement hands the gesture back to scrolling.
  const down = (e: React.PointerEvent) => {
    if (e.pointerType !== "touch" || (e.target as HTMLElement).closest("button,a,[data-grip]")) return;
    sw.current = { x0: e.clientX, y0: e.clientY, dx: 0, id: e.pointerId, on: false };
  };
  const mv = (e: React.PointerEvent) => {
    const s = sw.current;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x0, dy = e.clientY - s.y0;
    if (!s.on) { if (Math.abs(dy) > 10) { sw.current = null; return; } if (Math.abs(dx) > 12) { s.on = true; try { row.current?.setPointerCapture(e.pointerId); } catch { /* ignore */ } } else return; }
    s.dx = Math.max(-120, Math.min(120, dx));
    setSwipe(s.dx);
  };
  const up = () => {
    const s = sw.current;
    sw.current = null;
    setSwipe(0);
    if (!s?.on) return;
    if (s.dx > 80) onCheck(td, !done);
    else if (s.dx < -80 && !done) onSchedule(td);
  };
  const desktopDrag = !done && !vixi;
  const badges = late || td.priority >= 2 || (td.carriedOver && !done) || vixi || td.syncState === "error";
  return (
    <li
      ref={row} className="td-row vx-collapse" data-open={leaving !== "out"} data-done={done || undefined} data-leaving={leaving} data-lifted={lifted || undefined} data-pending={td.syncState !== "synced" || undefined}
      style={style} onPointerDown={down} onPointerMove={mv} onPointerUp={up} onPointerCancel={() => { sw.current = null; setSwipe(0); }}
    >
      <div className="td-row-clip">
        {swipe !== 0 && <span className="td-swipe-bg" data-dir={swipe > 0 ? "done" : "plan"} aria-hidden><Icon name={swipe > 0 ? "check" : "clock"} className="size-4" /></span>}
        <div
          className="td-row-inner" style={swipe ? { transform: `translate3d(${swipe}px,0,0)`, transition: "none" } : undefined}
          draggable={desktopDrag} onDragStart={(e) => { e.dataTransfer.setData(TODO_MIME, td.id); e.dataTransfer.setData("text/plain", td.title); e.dataTransfer.effectAllowed = "copy"; }}
        >
          {grip && !done && <span data-grip className="td-grip" aria-hidden {...grip}><Icon name="grip" className="size-3" /></span>}
          {vixi ? (
            <span className="td-mark" aria-hidden>{td.runStatus === "needs_input" ? <Icon name="alert" className="size-[18px] text-warn" /> : td.runStatus === "failed" ? <Icon name="x-circle" className="size-[18px] text-danger" /> : <Spinner className="size-4" />}</span>
          ) : (
            <button type="button" role="checkbox" aria-checked={done} className="td-check" onClick={() => onCheck(td, !done)} aria-label={done ? t("uncheck", { title: td.title }) : t("check", { title: td.title })} data-testid="todo-check">
              <svg viewBox="0 0 18 18" aria-hidden><rect x="0.75" y="0.75" width="16.5" height="16.5" rx="5.25" className="td-check-ring" /><path d="M5 9.3l2.6 2.6L13 6.6" className="td-check-tick" /></svg>
            </button>
          )}
          <div className="td-body">
            <p className="td-text">{td.title}</p>
            {badges && (
              <p className="td-meta">
                {late && <span className="badge badge-warn"><Icon name="clock" className="size-3" />{fmtDue(td.dueDate!, locale)}</span>}
                {td.priority >= 2 && <span className={cx("badge", td.priority === 3 && "badge-danger")}>{td.priority === 3 ? t("high") : t("medium")}</span>}
                {td.carriedOver && !done && <span className="badge badge-warn">{t("carriedOver")}</span>}
                {vixi && <span className={cx("badge", td.runStatus === "needs_input" ? "badge-warn" : td.runStatus === "failed" ? "badge-danger" : "badge-accent")}>{td.runStatus === "needs_input" ? t("needsYou") : td.runStatus === "failed" ? t("failed") : t("vixiWorking")}</span>}
                {vixi && td.sessionId && <Link href={`/app?s=${encodeURIComponent(td.sessionId)}`} className="link td-link">{t("openChat")}</Link>}
                {td.syncState === "error" && <span className="text-danger-text">{t("notSaved")}</span>}
              </p>
            )}
          </div>
          <div className="td-trail">
            <span className="td-info">
              {time && <span className="td-time">{time}</span>}
              {list && <span className="dot td-list-dot" style={{ color: list.color ?? "var(--muted)" }} title={list.name}><span className="sr-only">{list.name}</span></span>}
            </span>
            {!done && !vixi && (
              <span className="td-actions">
                <button type="button" className="icon-btn icon-btn-sm" onClick={() => onSchedule(td)} aria-label={t("schedule", { title: td.title })} title={t("scheduleShort")}><Icon name="calendar" /></button>
                <button type="button" className="icon-btn icon-btn-sm" onClick={() => onDelete(td)} aria-label={t("delete", { title: td.title })} title={t("deleteShort")}><Icon name="trash" /></button>
              </span>
            )}
          </div>
        </div>
      </div>
    </li>
  );
});

/** A past due day, short ("Nov 9"). */
function fmtDue(day: string, locale: string): string {
  try { return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(fromDayKey(day)); } catch { return day; }
}

/** The "all done for today" moment: a short prism burst and one line. Reduced motion: the line only. */
function AllDone({ t }: { t: (k: string) => string }) {
  const [gone, setGone] = useState(false);
  useEffect(() => { const i = setTimeout(() => setGone(true), 2600); return () => clearTimeout(i); }, []);
  const bits = useMemo(() => reduced() ? [] : Array.from({ length: 16 }, (_, i) => ({ a: (i / 16) * 360 + Math.random() * 14, d: 46 + Math.random() * 40, c: ["var(--p-violet)", "var(--p-sky)", "var(--p-mint)", "var(--p-peach)"][i % 4] })), []);
  if (gone) return null;
  return (
    <div className="td-alldone" role="status">
      <div className="td-burst" aria-hidden>{bits.map((b, i) => <span key={i} style={{ ["--a" as string]: `${b.a}deg`, ["--d" as string]: `${b.d}px`, background: b.c }} />)}</div>
      <p className="td-alldone-text vx-pop"><Icon name="check-circle" className="size-5 text-success" />{t("allDone")}</p>
    </div>
  );
}
