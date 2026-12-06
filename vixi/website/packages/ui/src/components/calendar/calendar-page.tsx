"use client";
// /app/calendar: Day, 3-day, Week (desktop default), Month, Agenda (phone default). One toolbar: Today, arrows, title, the
// view switch, a More menu (other views, Changes by Vixi, Automations), the Today panel toggle and New event. Desktop:
// quick add + mini month + calendar list on the left, the grid in the middle, Today on the right (collapsible). Phones
// and narrow windows: the grid full width, Today as a sheet, calendars in the More menu. Renders from the cached store at once, then revalidates; adjacent pages are prefetched so paging is
// instant. Keyboard: t today, d/x/w/m/a views, ←/→ pages, n new, / ask Vixi, Delete, ⌘Z undo. Deep links:
// ?date=YYYY-MM-DD&view=…&event=<id>&plan=YYYY-MM-DD.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EventDto, EventInput, QuickParseResult, RecurScope, TodoDto, TodoInput } from "@hermes/protocol";
import { covered, todaySections, visibleEvents, type Ghost } from "../../lib/time-store";
import { errorMessage } from "../../lib/hermes";
import { useRouter, useSearchParams } from "../../platform/router";
import { cx, Empty, ErrorBox } from "../ui";
import { Icon } from "../app/icons";
import { MenuItem, MenuPopover, MenuSection } from "../app/chat/permission-menu";
import { useLocale, useT } from "../i18n/provider";
import { TodayPanel } from "../today/today-panel";
import { AgendaView } from "./agenda-view";
import { CalendarList, CalSkeleton, ConnectStrip, GhostBar, NeedsWrite, QuickBar, ScopeDialog, Seg } from "./calendar-parts";
import { addDays, atMinutes, CAL_VIEWS, dayKey, fmtMonthYear, fromDayKey, MIN, minutesOfDay, shiftAnchor, startOfDay, viewRange, viewTitle, zoneLabel, type CalView } from "./dates";
import { ChangesSheet } from "./changes-sheet";
import { EventDrawer, type DraftEvent } from "./event-drawer";
import { isRecurring, snap } from "./layout";
import { Sheet } from "./sheet";
import { createCloseGuard } from "./sheet-guard";
import { MiniMonth, MonthView } from "./month-view";
import { TimeGrid } from "./time-grid";
import { tmpId, todayKey, useTime } from "./use-time";
import { TASKS_VIEW_PREF } from "../tasks/task-list";
import { useApp } from "../app/app-root";
import "./calendar.css";

const UI = "tavix:time-ui:";
const pref = (k: string) => { try { return localStorage.getItem(UI + k); } catch { return null; } };
const setPref = (k: string, v: string) => { try { localStorage.setItem(UI + k, v); } catch { /* ignore */ } };

function useMedia(q: string): boolean {
  const [m, setM] = useState(() => typeof matchMedia !== "undefined" && matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q);
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return m;
}

const isTyping = (el: Element | null) => !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || (el as HTMLElement).isContentEditable);

export function CalendarPage() {
  const t = useT("app.time.calendar");
  const tc = useT("app.time.common");
  const tk = useT("app.tasks");
  const { toast } = useApp();
  const locale = useLocale();
  const router = useRouter();
  const sp = useSearchParams();
  const { store, state } = useTime();
  const phone = useMedia("(max-width: 767px)");
  const wide = useMedia("(min-width: 1100px)");
  const xl = useMedia("(min-width: 1280px)");

  // ---------- view state ----------
  const qView = sp.get("view") as CalView | null;
  const [view, setViewRaw] = useState<CalView>(() => (qView && CAL_VIEWS.includes(qView) ? qView : (pref(phone ? "view-phone" : "view") as CalView | null) ?? (phone ? "agenda" : "week")));
  const setView = useCallback((v: CalView) => { setViewRaw(v); setPref(phone ? "view-phone" : "view", v); }, [phone]);
  useEffect(() => { if (phone && view === "week" && !qView && !pref("view-phone")) setViewRaw("agenda"); }, [phone]); // eslint-disable-line react-hooks/exhaustive-deps
  const [anchor, setAnchor] = useState<Date>(() => { const d = sp.get("date"); return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? fromDayKey(d) : startOfDay(Date.now()); });
  const [todaySheet, setTodaySheet] = useState(() => sp.get("pane") === "today");
  const [menu, setMenu] = useState(false);
  const [quickOpen, setQuickOpen] = useState(() => !phone);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const moreRef = useRef<HTMLDivElement>(null);
  const hasData = useRef(false);
  // Which way the grid arrives: sideways when paging in time, a plain crossfade when the view changes.
  const stage = useRef<{ view: CalView; from: number; dir: "next" | "prev" | "fade" }>({ view, from: 0, dir: "fade" });
  const [todayOpen, setTodayOpen] = useState(() => pref("today") !== "closed");
  const [scrollKey, setScrollKey] = useState(0);
  const [agendaDays, setAgendaDays] = useState(30);
  const [selected, setSelected] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<{ ev: EventDto | null; draft: DraftEvent | null } | null>(null);
  const [changesOpen, setChangesOpen] = useState(false);
  const [scope, setScope] = useState<{ kind: "save" | "delete" | "move"; run: (s: RecurScope) => void } | null>(null);
  const [quickMode, setQuickMode] = useState<"add" | "ask">("add");
  const [accepting, setAccepting] = useState(false);
  const [connectHidden, setConnectHidden] = useState(() => pref("connect") === "hidden");
  const quickRef = useRef<HTMLInputElement>(null);
  const weekStart = state.settings.weekStart;
  const { days, from, to } = useMemo(() => {
    const r = viewRange(view, anchor, weekStart);
    return view === "agenda" ? { days: r.days, from: r.from, to: addDays(r.from, agendaDays) } : r;
  }, [view, anchor, weekStart, agendaDays]);

  // ---------- data ----------
  useEffect(() => { void store.loadStatus().catch((e) => store.notify({ text: errorMessage(e), kind: "error" })); }, [store]);
  useEffect(() => {
    store.setView(+from, +to);
    const pad = view === "month" ? 0 : 7;
    // Nothing on screen yet: the error takes the grid's place (with Try again); otherwise a toast is enough.
    void store.loadRange(+addDays(from, -pad), +addDays(to, pad)).then(() => setLoadError(null)).catch((e) => {
      setLoadError(errorMessage(e));
      if (hasData.current) store.notify({ text: errorMessage(e), kind: "error" });
    });
    // Prefetch the next and previous page in the background (paging is instant).
    const idle = setTimeout(() => {
      for (const dir of [1, -1] as const) {
        const r = viewRange(view, shiftAnchor(view, anchor, dir), weekStart);
        void store.loadRange(+addDays(r.from, -pad), +addDays(r.to, pad)).catch(() => undefined);
      }
    }, 400);
    return () => clearTimeout(idle);
  }, [store, view, anchor, weekStart, from, to, state.settings.showAiLayer, reload]);
  // Revalidate when the app comes back to the front.
  useEffect(() => {
    const on = () => { if (document.visibilityState === "visible") { void store.refreshView(); void store.loadTodos(true).catch(() => undefined); } };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [store]);

  const events = useMemo(() => visibleEvents(state, +from, +to), [state, from, to]);
  const occurrences = useMemo(() => (state.settings.showAiLayer ? state.occurrences.filter((o) => { const x = Date.parse(o.at); return x >= +from && x < +to; }) : []), [state.occurrences, state.settings.showAiLayer, from, to]);
  const ghosts = state.ghosts;
  const writable = state.calendars.filter((c) => c.access === "owner" || c.access === "writer");
  const defaultCal = writable.find((c) => c.isDefault) ?? writable.find((c) => c.isPrimary) ?? writable[0];
  const tz = useMemo(() => zoneLabel(locale), [locale]);
  const providerConnected = state.accounts.some((a) => a.provider !== "vixi");
  const needsWrite = state.accounts.find((a) => a.status === "needs_write" || (a.provider !== "vixi" && !a.canWrite));

  // ---------- deep links ----------
  const linked = useRef(false);
  useEffect(() => {
    if (linked.current) return;
    const id = sp.get("event");
    if (id && state.events[id]) { linked.current = true; setSelected(id); setDrawer({ ev: state.events[id]!, draft: null }); }
    else if (!id) linked.current = true;
  }, [sp, state.events]);
  const planned = useRef(false);

  // ---------- actions ----------
  const draftDto = useCallback((input: EventInput): EventDto => {
    const cal = state.calendars.find((c) => c.id === input.calendarId) ?? defaultCal;
    const now = new Date().toISOString();
    return {
      id: tmpId("evt"), calendarId: cal?.id ?? "", provider: cal?.provider ?? "vixi", providerEventId: null, htmlLink: null, title: input.title,
      notes: input.notes ?? null, location: input.location ?? null, conferenceUrl: null, start: input.start ?? now, end: input.end ?? now, allDay: !!input.allDay,
      startDate: input.startDate, endDate: input.endDate, tz: null, recurrence: input.recurrence ?? null, recurringEventId: null, originalStart: null,
      status: "confirmed", attendees: (input.attendees ?? []).map((a) => ({ ...a, response: "needsAction" as const })), organizer: null, myResponse: null,
      reminders: input.reminders ?? null, color: input.color ?? null, source: "user", syncState: "pending", editable: true, updatedAt: now, todoId: input.todoId ?? null,
    };
  }, [state.calendars, defaultCal]);
  const create = useCallback((input: EventInput) => {
    const full = { ...input, calendarId: input.calendarId ?? defaultCal?.id };
    return store.createEvent(full, draftDto(full));
  }, [store, draftDto, defaultCal]);

  const goTo = useCallback((d: Date, v?: CalView) => { setAnchor(startOfDay(d)); if (v) setView(v); }, [setView]);
  const openEvent = useCallback((ev: EventDto) => { setSelected(ev.id); setDrawer({ ev, draft: null }); }, []);
  const closeGuard = useRef(createCloseGuard()).current;
  const closeDrawer = useCallback(() => { closeGuard.closed(); setDrawer(null); }, [closeGuard]);
  const newAt = useCallback((start: Date, end: Date, title = "", allDay = false, more = false) => setDrawer({ ev: null, draft: { start, end, title, allDay, more } }), []);
  const newNow = useCallback(() => {
    const base = view === "day" || view === "3day" || view === "week" ? (days.some((d) => +d === +startOfDay(Date.now())) ? new Date() : atMinutes(anchor, 9 * 60)) : atMinutes(anchor, 9 * 60);
    const s = atMinutes(base, snap(minutesOfDay(base) + 15, 30));
    newAt(s, new Date(+s + state.settings.defaultDurationMin * MIN));
  }, [view, days, anchor, newAt, state.settings.defaultDurationMin]);

  const withScope = useCallback((ev: EventDto, kind: "save" | "delete" | "move", run: (s: RecurScope) => void) => {
    if (isRecurring(ev)) setScope({ kind, run: (s) => { setScope(null); run(s); } });
    else run("this");
  }, []);
  const onMove = useCallback((ev: EventDto, start: Date, end: Date, dup: boolean) => {
    if (dup) { void create({ title: ev.title, calendarId: ev.calendarId, start: start.toISOString(), end: end.toISOString(), location: ev.location, notes: ev.notes }); return; }
    withScope(ev, "move", (s) => void store.updateEvent(ev, { start: start.toISOString(), end: end.toISOString() }, s));
  }, [create, store, withScope]);
  const onMoveDay = useCallback((ev: EventDto, n: number) => {
    const s = addDays(Date.parse(ev.start), n), e = addDays(Date.parse(ev.end), n);
    withScope(ev, "move", (sc) => void store.updateEvent(ev, ev.allDay ? { allDay: true, startDate: dayKey(s), endDate: dayKey(e), start: s.toISOString(), end: e.toISOString() } : { start: s.toISOString(), end: e.toISOString() }, sc));
  }, [store, withScope]);
  const onDelete = useCallback((ev: EventDto) => {
    setDrawer(null);
    withScope(ev, "delete", (s) => void store.deleteEvent(ev, s, { notifyGuests: ev.attendees.length > 1 }));
  }, [store, withScope]);
  const timeBlock = useCallback(async (td: TodoDto, start: Date) => {
    const dur = td.priority >= 2 ? 60 : 30;
    const end = new Date(+start + dur * MIN);
    store.dispatch({ t: "todos", todos: [{ ...td, plannedFor: dayKey(start) }] });
    await create({ title: td.title, start: start.toISOString(), end: end.toISOString(), todoId: td.id });
  }, [store, create]);
  const onDropTodo = useCallback((todoId: string, start: Date) => { const td = state.todos[todoId]; if (td) void timeBlock(td, start); }, [state.todos, timeBlock]);
  /** Swipe-left / the clock button: the next free 30 minutes today (or tomorrow morning). */
  const scheduleSoon = useCallback(async (td: TodoDto) => {
    try {
      const now = new Date();
      const slots = await store.client.time.findTime({ durationMin: td.priority >= 2 ? 60 : 30, from: now.toISOString(), to: addDays(startOfDay(now), 2).toISOString(), count: 1 });
      const s = slots[0] ? new Date(slots[0].start) : atMinutes(addDays(now, 1), 9 * 60);
      await timeBlock(td, s);
      store.notify({ text: t("blocked", { title: td.title, time: s.toLocaleString(locale, { weekday: "short", hour: "numeric", minute: "2-digit" }) }), kind: "success" });
    } catch (e) { store.notify({ text: errorMessage(e), kind: "error" }); }
  }, [store, timeBlock, t, locale]);

  const acceptGhost = useCallback(async (g: Ghost) => {
    store.removeGhost(g.id);
    await create({ title: g.title, start: g.start, end: g.end, ...(g.todoId ? { todoId: g.todoId } : {}) });
  }, [store, create]);
  const acceptAll = useCallback(async () => {
    setAccepting(true);
    const list = [...ghosts];
    store.setGhosts([]);
    await Promise.all(list.map((g) => create({ title: g.title, start: g.start, end: g.end, ...(g.todoId ? { todoId: g.todoId } : {}) })));
    setAccepting(false);
  }, [ghosts, store, create]);

  const planDay = useCallback(async (date: string) => {
    const p = await store.client.time.planDay(date);
    if (!p.blocks.length) { store.notify({ text: t("planNothing"), kind: "info" }); return; }
    store.setGhosts(p.blocks.map((b) => ({ id: `plan:${b.todoId}`, title: b.title, start: b.start, end: b.end, source: "plan_day" as const, todoId: b.todoId })));
    goTo(fromDayKey(date), phone ? "day" : view === "month" || view === "agenda" ? "day" : view);
    setTodaySheet(false);
    setScrollKey((k) => k + 1);
  }, [store, goTo, phone, view, t]);
  useEffect(() => {
    const d = sp.get("plan");
    if (planned.current || !d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    planned.current = true;
    void planDay(d).catch((e) => store.notify({ text: errorMessage(e), kind: "error" }));
  }, [sp, planDay, store]);

  /** Words without a time become a to-do. It shows in Today; when that is closed (or the day is later) say where it went. */
  const addTodoSeen = useCallback((input: TodoInput) => {
    const had = new Set(Object.keys(store.get().todos));
    void store.addTodo(input);
    const made = Object.values(store.get().todos).find((x) => !had.has(x.id));
    if (!made) return;
    const s = todaySections([made], todayKey(), null);
    const inToday = s.overdue.length + s.today.length + s.vixi.length + s.anytime.length > 0;
    const asSheet = phone || !xl;
    if (inToday && (asSheet ? todaySheet : todayOpen)) return;
    toast(tk("add.elsewhere", { name: inToday ? t("today") : tk("views.upcoming") }), "success", { ms: 6000, key: "task-added", action: inToday
      ? { label: t("showToday"), onClick: () => { if (asSheet) setTodaySheet(true); else { setTodayOpen(true); setPref("today", "open"); } } }
      : { label: tk("openTasks"), onClick: () => { try { localStorage.setItem(TASKS_VIEW_PREF, "upcoming"); } catch { /* storage blocked */ } router.push("/app/tasks"); } } });
  }, [store, phone, xl, todaySheet, todayOpen, toast, t, tk, router]);

  const parse = useCallback(async (text: string): Promise<QuickParseResult | null> => {
    try { return await store.client.time.parse(text, tz.iana, new Date().toISOString()); } catch { return null; }
  }, [store, tz.iana]);
  const quickAdd = useCallback((r: QuickParseResult, text: string) => {
    if (r.kind === "event" && r.event?.start) {
      const start = new Date(r.event.start);
      const end = r.event.end ? r.event.end : new Date(+start + (r.event.durationMin ?? state.settings.defaultDurationMin) * MIN).toISOString();
      void create({ ...r.event, end });
      goTo(start);
      setScrollKey((k) => k + 1);
    } else addTodoSeen(r.kind === "todo" && r.todo ? r.todo : { title: text });
  }, [create, goTo, addTodoSeen, state.settings.defaultDurationMin]);
  /** Ask Vixi: "find 2 hours for deep work this week" is answered here as ghost events; anything else opens the chat. */
  const ask = useCallback(async (text: string) => {
    const m = /\bfind\b.*?(\d+(?:[.,]\d+)?)\s*(h|hours?|hrs?|m|mins?|minutes?)\b(?:\s+(?:for|to)\s+(.+?))?(?:\s+(today|tomorrow|this week|next week))?\s*$/i.exec(text);
    if (m) {
      const n = Number(m[1]!.replace(",", "."));
      const dur = Math.round(/^h/i.test(m[2]!) ? n * 60 : n);
      const when = (m[4] ?? "this week").toLowerCase();
      const now = new Date();
      const fromD = when === "tomorrow" ? addDays(startOfDay(now), 1) : when === "next week" ? addDays(startOfDay(now), 7 - ((now.getDay() - weekStart + 7) % 7)) : now;
      const toD = when === "today" ? addDays(startOfDay(now), 1) : when === "tomorrow" ? addDays(startOfDay(now), 2) : addDays(fromD, when === "next week" ? 7 : Math.max(1, 7 - ((now.getDay() - weekStart + 7) % 7)));
      const title = (m[3] ?? "").replace(/\b(this|next) week\b|\btoday\b|\btomorrow\b/gi, "").trim() || t("focusTime");
      const slots = await store.client.time.findTime({ durationMin: Math.max(5, dur), from: fromD.toISOString(), to: toD.toISOString(), count: 3 });
      if (!slots.length) { store.notify({ text: t("noSlots"), kind: "info" }); return; }
      store.setGhosts(slots.map((s, i) => ({ id: `ft:${i}:${s.start}`, title: title.charAt(0).toUpperCase() + title.slice(1), start: s.start, end: s.end, source: "find_time" as const, reason: s.reason })));
      const first = new Date(slots[0]!.start);
      if (view === "month" || view === "agenda") setView(phone ? "3day" : "week");
      goTo(first);
      setScrollKey((k) => k + 1);
      return;
    }
    router.push(`/app?q=${encodeURIComponent(text)}`);
  }, [store, router, t, weekStart, view, setView, phone, goTo]);

  const openQuick = (mode: "add" | "ask") => { setQuickMode(mode); setQuickOpen(true); setTimeout(() => quickRef.current?.focus(), 0); };
  const toggleAi = () => { void store.setSettings({ showAiLayer: !state.settings.showAiLayer }).catch(() => undefined); };

  // ---------- keyboard ----------
  const viewsKeys: Record<string, CalView> = { d: "day", x: "3day", w: "week", m: "month", a: "agenda" };
  const keyOf = (v: CalView) => Object.keys(viewsKeys).find((k) => viewsKeys[k] === v);
  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  onKeyRef.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented || drawer || scope) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
      if (isTyping(document.activeElement)) return;
      e.preventDefault();
      const label = store.undo();
      store.notify({ text: label ? tc("undid", { title: label }) : tc("nothingToUndo"), kind: "info" });
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || isTyping(document.activeElement)) return;
    const k = e.key;
    if (k === "t") { goTo(new Date()); setScrollKey((x) => x + 1); }
    else if (viewsKeys[k]) setView(viewsKeys[k]!);
    else if (k === "ArrowLeft" || k === "ArrowRight") { if ((document.activeElement as HTMLElement | null)?.closest("[data-cal-item]")) return; setAnchor((a) => shiftAnchor(view, a, (k === "ArrowRight") !== (document.dir === "rtl") ? 1 : -1)); }
    else if (k === "n") newNow();
    else if (k === "/") openQuick("ask");
    else if ((k === "Delete" || k === "Backspace") && selected && state.events[selected]?.editable) onDelete(state.events[selected]!);
    else if (k === "Escape" && state.ghosts.length) store.setGhosts([]);
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => onKeyRef.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // ---------- render ----------
  // The agenda is an open list from a day on: on a phone its range ("Dec 2, 2026 – May 30, 2027") never fits, the month does.
  const title = view === "agenda" && phone ? fmtMonthYear(from, locale) : viewTitle(view, view === "agenda" ? [from, addDays(to, -1)] : days, locale, phone);
  // The switch holds the everyday views; the rest sit in the More menu (phones have room for theirs and no week view).
  const segViews: CalView[] = phone ? ["agenda", "day", "3day", "month"] : ["day", "week", "month"];
  const moreViews = phone ? [] : CAL_VIEWS.filter((v) => !segViews.includes(v));
  const showSide = wide && !phone;
  const todayAsSheet = phone || !xl;
  const showToday = !todayAsSheet && todayOpen;
  const ready = covered(state.loaded, +from, +to);
  hasData.current = events.length > 0 || state.loaded.length > 0;
  const loading = !ready && !loadError && !hasData.current;
  const failed = !!loadError && !ready && !events.length;
  const nowMs = Date.now();
  const nothing = view === "agenda" && !loading && !failed && !events.length && !occurrences.length && !(nowMs >= +from && nowMs < +to);
  if (stage.current.view !== view) stage.current = { view, from: +from, dir: "fade" };
  else if (stage.current.from !== +from) stage.current = { view, from: +from, dir: !stage.current.from ? "fade" : +from > stage.current.from ? "next" : "prev" };
  const openAutomation = (id: string) => router.push(`/app/automations/${encodeURIComponent(id)}`);
  const createOn = (d: Date) => { if (!closeGuard.blocked()) newAt(atMinutes(d, 9 * 60), atMinutes(d, 9 * 60 + state.settings.defaultDurationMin)); };
  const goToday = () => { goTo(new Date()); setScrollKey((k) => k + 1); };
  const toggleToday = () => {
    if (todayAsSheet) setTodaySheet((o) => !o);
    else setTodayOpen((o) => { setPref("today", o ? "closed" : "open"); return !o; });
  };
  const todayOn = todayAsSheet ? todaySheet : todayOpen;
  const grid = view === "month" ? (
    <MonthView anchor={anchor} weekStart={weekStart} events={events} occurrences={occurrences} calendars={state.calendars} locale={locale} t={t} compact={phone}
      onOpen={openEvent} onPickDay={(d) => goTo(d, "day")} onCreateDay={createOn} onMoveDay={onMoveDay} onOpenAutomation={openAutomation} />
  ) : view === "agenda" ? (
    <AgendaView from={from} days={agendaDays} events={events} occurrences={occurrences} calendars={state.calendars} locale={locale} t={t}
      onOpen={openEvent} onOpenAutomation={openAutomation} onCreateDay={createOn} onNearEnd={() => setAgendaDays((n) => (n < 180 ? n + 30 : n))} />
  ) : (
    <TimeGrid
      days={days} events={events} occurrences={occurrences} ghosts={ghosts} calendars={state.calendars} settings={state.settings} locale={locale} tzLabel={tz.short}
      selectedId={selected} compact={phone} t={t} scrollKey={scrollKey}
      onOpen={openEvent} onCreate={(s, e, title) => { if (!closeGuard.blocked()) void create({ title, start: s.toISOString(), end: e.toISOString() }); }}
      onCreateDetailed={(s, e, title) => { if (!closeGuard.blocked()) newAt(s, e, title, false, true); }} onMove={onMove} onDropTodo={onDropTodo}
      onOpenAutomation={openAutomation} onAcceptGhost={(g) => void acceptGhost(g)} onDiscardGhost={(g) => store.removeGhost(g.id)}
      onPickDay={(d) => goTo(d, "day")}
    />
  );
  const quick = <QuickBar t={t} locale={locale} mode={quickMode} setMode={setQuickMode} parse={parse} onAdd={quickAdd} onAsk={ask} inputRef={quickRef} />;
  const showConnect = state.statusLoaded && !providerConnected && !connectHidden;

  return (
    <div className="cal-root" data-phone={phone || undefined} data-testid="calendar-page">
      <header className="cal-bar">
        <div className="cal-bar-start">
          <button type="button" className="btn btn-secondary cal-bar-today" onClick={goToday} aria-keyshortcuts="t" title={`${t("today")} (T)`}>{t("today")}</button>
          <div className="cal-bar-nav">
            <button type="button" className="icon-btn" onClick={() => setAnchor((a) => shiftAnchor(view, a, -1))} aria-label={t("prev")} title={t("prev")}><Icon name="chevron-left" className="size-[18px] rtl:-scale-x-100" /></button>
            <button type="button" className="icon-btn" onClick={() => setAnchor((a) => shiftAnchor(view, a, 1))} aria-label={t("next")} title={t("next")}><Icon name="chevron-right" className="size-[18px] rtl:-scale-x-100" /></button>
          </div>
          <h1 className="cal-title" aria-live="polite" title={tz.iana}>{title}</h1>
        </div>
        <Seg<CalView> label={t("viewLabel")} value={view} onChange={setView} options={segViews.map((v) => ({ value: v, label: t(`views.${v}`), keys: keyOf(v) }))} className="cal-bar-views" />
        <div className="cal-bar-end">
          <div className="cal-bar-more" ref={moreRef}>
            <button type="button" className="icon-btn" aria-haspopup="menu" aria-expanded={menu} aria-label={t("moreMenu")} title={t("moreMenu")} onClick={() => setMenu((m) => !m)} data-testid="calendar-more"><Icon name="more" className="size-[18px]" /></button>
            <MenuPopover open={menu} onClose={() => setMenu(false)} anchor={moreRef} label={t("moreMenu")} align="end" className="!bottom-auto top-full !mb-0 mt-2 !origin-top-right rtl:!origin-top-left">
              {moreViews.length > 0 && (
                <>
                  <MenuSection title={t("viewLabel")}>
                    {moreViews.map((v) => <MenuItem key={v} radio checked={view === v} onSelect={() => { setView(v); setMenu(false); }}><span className="cal-menu-key">{t(`views.${v}`)}<kbd className="menu-kbd">{keyOf(v)?.toUpperCase()}</kbd></span></MenuItem>)}
                  </MenuSection>
                  <div className="menu-sep" role="separator" />
                </>
              )}
              {!showSide && <MenuItem icon={<Icon name="plus" className="size-[18px]" />} onSelect={() => { setMenu(false); openQuick("add"); }}>{t("quick.open")}</MenuItem>}
              <MenuItem icon={<Icon name="clock" className="size-[18px]" />} testid="changes-open" onSelect={() => { setMenu(false); setChangesOpen(true); }}>{t("changes.title")}</MenuItem>
              <MenuItem icon={<Icon name="bolt" className="size-[18px]" />} onSelect={() => { setMenu(false); router.push("/app/automations"); }}>{t("automations")}</MenuItem>
              {!showSide && state.calendars.length > 0 && (
                <>
                  <div className="menu-sep" role="separator" />
                  <MenuSection title={t("sideLabel")}>
                    {state.calendars.map((c) => (
                      <MenuItem key={c.id} radio checked={c.visible} icon={<span className="cal-dot" style={{ ["--c" as string]: c.color }} />} onSelect={() => void store.setCalendar(c, { visible: !c.visible })}>{c.name}</MenuItem>
                    ))}
                    <MenuItem radio checked={state.settings.showAiLayer} icon={<Icon name="sparkle" className="size-[18px]" />} onSelect={toggleAi}>{t("side.aiLayer")}</MenuItem>
                  </MenuSection>
                </>
              )}
            </MenuPopover>
          </div>
          <button type="button" className="icon-btn cal-bar-panel" aria-pressed={todayOn} onClick={toggleToday} aria-label={todayOn ? t("hideToday") : t("showToday")} title={todayOn ? t("hideToday") : t("showToday")} data-testid="today-toggle">
            <Icon name={todayAsSheet ? "check-circle" : "sidebar"} className={cx("size-[18px]", !todayAsSheet && "-scale-x-100")} />
          </button>
          <button type="button" className="btn btn-primary chip-reveal cal-new" onClick={newNow} aria-keyshortcuts="n" title={`${t("new")} (N)`} data-testid="new-event"><Icon name="plus" className="size-4" /><span className="chip-label cal-new-label"><span>{t("new")}</span></span></button>
        </div>
      </header>

      {(needsWrite || showConnect) && (
        <div className="cal-notices">
          {needsWrite && <NeedsWrite href={`/app/connections?connect=${needsWrite.provider === "microsoft" ? "microsoft" : "google"}&access=calendar_edit`} text={t("needsWrite", { account: needsWrite.label })} cta={tc("allow")} />}
          {showConnect && <ConnectStrip t={t} onDismiss={() => { setConnectHidden(true); setPref("connect", "hidden"); }} />}
        </div>
      )}

      <div className="cal-body-row">
        {showSide && (
          <aside className="cal-side" aria-label={t("sideLabel")}>
            {quick}
            <MiniMonth anchor={anchor} weekStart={weekStart} range={view === "month" || view === "agenda" ? { from: anchor, to: anchor } : { from: days[0]!, to: addDays(days[days.length - 1]!, 1) }} locale={locale} t={t} onPick={(d) => goTo(d)} />
            <CalendarList accounts={state.accounts} calendars={state.calendars} showAi={state.settings.showAiLayer} t={t} onToggle={(c) => void store.setCalendar(c, { visible: !c.visible })} onToggleAi={toggleAi} />
          </aside>
        )}
        <section className="cal-main" aria-label={title}>
          {!showSide && quickOpen && quick}
          <div key={`${view}:${+from}:${failed ? "e" : loading ? "l" : "g"}`} className="cal-stage" data-dir={stage.current.dir}>
            {failed ? (
              <div className="cal-state"><ErrorBox onRetry={() => { setLoadError(null); setReload((n) => n + 1); }} retryLabel={tc("retry")}>{loadError}</ErrorBox></div>
            ) : loading ? (
              <CalSkeleton view={view} days={days.length} gutter={phone ? 48 : 56} label={t("gridLabel")} />
            ) : nothing ? (
              <div className="cal-state"><Empty icon={<Icon name="calendar" className="size-5" />} title={t("nothingPlanned")} action={<button type="button" className="btn btn-secondary" onClick={newNow}>{t("new")}</button>} /></div>
            ) : grid}
          </div>
          {ghosts.length > 0 && <GhostBar count={ghosts.length} t={t} busy={accepting} onAcceptAll={() => void acceptAll()} onDiscard={() => store.setGhosts([])} />}
        </section>
        {showToday && (
          <aside className="cal-today-col vx-fade">
            <TodayPanel onPlanDay={planDay} onSchedule={(td) => void scheduleSoon(td)} onClose={() => { setTodayOpen(false); setPref("today", "closed"); }} />
          </aside>
        )}
      </div>

      {/* Where the Today column does not fit (phones, narrow windows) it opens as a sheet from the toolbar. */}
      <Sheet open={todayAsSheet && todaySheet} onClose={() => setTodaySheet(false)} label={t("today")} closeLabel={t("drawer.close")} testid="today-sheet" flush tall>
        <TodayPanel onPlanDay={planDay} onSchedule={(td) => void scheduleSoon(td)} full />
      </Sheet>
      <EventDrawer
        open={!!drawer} event={drawer?.ev ? state.events[drawer.ev.id] ?? drawer.ev : null} draft={drawer?.draft ?? null} calendars={state.calendars} settings={state.settings} locale={locale} t={t}
        onClose={closeDrawer}
        onSave={(input, ev) => {
          closeDrawer();
          // Saved onto a day that is not on screen (the date was changed in the form): go there, so the result is seen.
          const at = input.start ? new Date(input.start) : null;
          const reveal = () => { if (at && (+at < +from || +at >= +(view === "agenda" ? addDays(from, 7) : to))) { goTo(at); setScrollKey((k) => k + 1); } };
          if (!ev) { void create(input as EventInput); reveal(); return; }
          withScope(ev, "save", (s) => { void store.updateEvent(ev, input, s); reveal(); });
        }}
        onDelete={onDelete}
        onRsvp={(ev, r) => void store.rsvp(ev, r)}
        onAsk={(ev, ttl) => router.push(`/app?q=${encodeURIComponent(ev ? t("askAbout", { title: ev.title, when: new Date(ev.start).toLocaleString(locale, { weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) }) : t("askNew", { title: ttl || t("untitled") }))}`)}
      />
      <ChangesSheet open={changesOpen} onClose={() => setChangesOpen(false)} store={store} t={t} tc={tc} />
      <ScopeDialog open={!!scope} kind={scope?.kind ?? "save"} t={t} onPick={(s) => scope?.run(s)} onClose={() => { setScope(null); void store.refreshView(); }} />
    </div>
  );
}
