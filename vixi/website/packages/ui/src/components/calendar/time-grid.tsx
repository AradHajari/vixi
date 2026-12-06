"use client";
// Day / 3-day / week time grid. Custom (no calendar library): overlap columns from layout.ts, an all-day lane, the now
// line, working-hours shading, and direct manipulation with pointer events: drag on empty space to create (inline title),
// drag an event to move (Alt = duplicate), drag its bottom edge to resize, drop a todo from the Today panel to time-block.
// While dragging nothing re-renders: one preview element is moved with transforms in rAF (60 fps); state changes on drop.
// Touch: a long press (350 ms) starts a drag and stops the page from scrolling; a tap opens / creates.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { AiOccurrenceDto, CalendarDto, CalendarSettings, EventDto } from "@hermes/protocol";
import type { Ghost } from "../../lib/time-store";
import { Icon } from "../app/icons";
import { addDays, atMinutes, DAY_MIN, dayKey, fmtDayNum, fmtHour, fmtTime, fmtTimeRange, fmtWeekday, hmToMin, isSameDay, MIN, minutesOfDay, startOfDay } from "./dates";
import { clamp, conflictIds, createRange, daySegments, eventSpan, inAllDayLane, laneRows, layoutColumns, moveBy, resizeTo, SNAP_MIN, snap, type Placed } from "./layout";
import { scrollBehavior } from "../../lib/motion";

export interface GridCallbacks {
  onOpen: (e: EventDto) => void;
  onCreate: (start: Date, end: Date, title: string) => void;
  /** Opens the full drawer for a new event (from the inline title's "More options"). */
  onCreateDetailed: (start: Date, end: Date, title: string, allDay?: boolean) => void;
  onMove: (e: EventDto, start: Date, end: Date, duplicate: boolean) => void;
  onDropTodo: (todoId: string, start: Date) => void;
  onOpenAutomation: (id: string) => void;
  onAcceptGhost: (g: Ghost) => void;
  onDiscardGhost: (g: Ghost) => void;
  onPickDay: (d: Date) => void;
}

interface Props extends GridCallbacks {
  days: Date[];
  events: EventDto[];
  occurrences: AiOccurrenceDto[];
  ghosts: Ghost[];
  calendars: CalendarDto[];
  settings: CalendarSettings;
  locale?: string;
  tzLabel: string;
  selectedId: string | null;
  compact: boolean;
  t: (k: string, v?: Record<string, string | number>) => string;
  /** Bumped to scroll back to now (Today button). */
  scrollKey: number;
}

type Drag =
  | { kind: "create"; dayIdx: number; a: number; b: number; pointerId: number }
  | { kind: "move" | "resize"; ev: EventDto; dayIdx: number; startMin: number; durMin: number; grabMin: number; deltaMin: number; deltaDays: number; dup: boolean; pointerId: number; moved: boolean; segStartMin: number; segEndMin: number };

const LONG_PRESS_MS = 350;
const MOVE_SLOP = 4;
export const TODO_MIME = "application/x-vixi-todo";

function colorOf(e: { color?: string | null; calendarId?: string }, cals: Map<string, CalendarDto>): string {
  return e.color ?? (e.calendarId ? cals.get(e.calendarId)?.color : undefined) ?? "#7b6cf2";
}

export const TimeGrid = memo(function TimeGrid(p: Props) {
  const { days, events, occurrences, ghosts, calendars, settings, locale, compact, t } = p;
  const hourPx = compact ? 44 : 48;
  const cals = useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const colsRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const previewLabel = useRef<HTMLSpanElement>(null);
  const drag = useRef<Drag | null>(null);
  const raf = useRef(0);
  const lastPt = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDragEnd = useRef(0);
  const srcEl = useRef<Element | null>(null);
  const { onOpen: openEv } = p;
  // The click that ends a drag must not open the event.
  const openGuard = useCallback((ev: EventDto) => { if (Date.now() - lastDragEnd.current > 250) openEv(ev); }, [openEv]);
  const [dragging, setDragging] = useState<null | "create" | "move" | "resize">(null);
  const [draft, setDraft] = useState<{ dayIdx: number; startMin: number; endMin: number } | null>(null);
  const [todoOver, setTodoOver] = useState<{ dayIdx: number; min: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(i); }, []);

  const workStart = hmToMin(settings.workStart, 540), workEnd = hmToMin(settings.workEnd, 1020);
  const workDays = new Set(settings.workDays);

  // ---------- data per day ----------
  const timed = useMemo(() => events.filter((e) => !inAllDayLane(e)), [events]);
  const lane = useMemo(() => laneRows(events.filter((e) => inAllDayLane(e)).map((e) => ({ ...eventSpan(e), id: e.id, ev: e })), days), [events, days]);
  const laneRowsN = lane.reduce((m, r) => Math.max(m, r.row + 1), 0);
  const [laneOpen, setLaneOpen] = useState(false);
  const laneMax = laneOpen ? laneRowsN : Math.min(laneRowsN, 2);

  type Item = { key: string; kind: "event" | "ai" | "ghost"; ev?: EventDto; occ?: AiOccurrenceDto; ghost?: Ghost; startMin: number; endMin: number; startsBefore: boolean; endsAfter: boolean };
  const perDay = useMemo(() => days.map((d) => {
    const items: Item[] = [];
    for (const e of timed) {
      const sp = eventSpan(e);
      for (const s of daySegments({ ...sp, e }, [d])) items.push({ key: e.id, kind: "event", ev: e, startMin: s.startMin, endMin: s.endMin, startsBefore: s.startsBefore, endsAfter: s.endsAfter });
    }
    for (const o of occurrences) {
      const st = Date.parse(o.at);
      if (!isSameDay(st, d)) continue;
      const m = minutesOfDay(st);
      items.push({ key: `ai:${o.automationId}:${o.at}`, kind: "ai", occ: o, startMin: m, endMin: Math.min(DAY_MIN, m + Math.max(15, o.durationMin)), startsBefore: false, endsAfter: false });
    }
    for (const g of ghosts) {
      for (const s of daySegments({ start: Date.parse(g.start), end: Date.parse(g.end), g }, [d])) items.push({ key: `ghost:${g.id}`, kind: "ghost", ghost: g, startMin: s.startMin, endMin: s.endMin, startsBefore: s.startsBefore, endsAfter: s.endsAfter });
    }
    const base = +startOfDay(d);
    const spans = items.map((i) => ({ id: i.key, start: base + i.startMin * MIN, end: base + i.endMin * MIN }));
    const placed = layoutColumns(spans);
    const busy = items.filter((i) => i.kind === "event" && i.ev!.myResponse !== "declined").map((i) => ({ id: i.key, start: base + i.startMin * MIN, end: base + i.endMin * MIN }));
    return { items, placed, conflicts: conflictIds(busy) };
  }), [days, timed, occurrences, ghosts]);

  // ---------- scroll to now / working hours ----------
  const showsToday = days.some((d) => isSameDay(d, now));
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const target = showsToday ? minutesOfDay(Date.now()) - 120 : workStart - 60;
    el.scrollTop = Math.max(0, (target / 60) * hourPx);
    // Only on mount, page change and the Today button: never while the user is looking around.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.scrollKey, dayKey(days[0]!), days.length, hourPx]);

  // ---------- pointer geometry ----------
  const geo = useCallback((x: number, y: number) => {
    const cols = colsRef.current!.getBoundingClientRect();
    const w = cols.width / days.length;
    const dayIdx = clamp(Math.floor((x - cols.left) / w), 0, days.length - 1);
    const min = ((y - cols.top) / hourPx) * 60;
    return { dayIdx, min, colW: w, cols };
  }, [days.length, hourPx]);

  const paint = useCallback(() => {
    raf.current = 0;
    const d = drag.current, el = previewRef.current;
    if (!d || !el) return;
    const { x, y } = lastPt.current;
    // Auto-scroll near the edges.
    const sc = scrollRef.current!;
    const r = sc.getBoundingClientRect();
    if (y < r.top + 36) sc.scrollTop -= 10; else if (y > r.bottom - 36) sc.scrollTop += 10;
    const g = geo(x, y);
    let dayIdx: number, s: number, e: number;
    if (d.kind === "create") {
      d.b = clamp(g.min, 0, DAY_MIN);
      const rg = createRange(d.a, d.b, 15);
      dayIdx = d.dayIdx; s = rg.startMin; e = Math.max(rg.endMin, rg.startMin + 15);
    } else if (d.kind === "move") {
      d.deltaMin = snap(g.min - d.grabMin - d.segStartMin);
      d.deltaDays = g.dayIdx - d.dayIdx;
      if (d.deltaMin || d.deltaDays) d.moved = true;
      dayIdx = g.dayIdx; s = clamp(d.segStartMin + d.deltaMin, 0, DAY_MIN - 15); e = Math.min(DAY_MIN, s + (d.segEndMin - d.segStartMin));
    } else {
      const end = clamp(snap(g.min), d.segStartMin + 15, DAY_MIN);
      d.deltaMin = end - d.segEndMin;
      if (d.deltaMin) d.moved = true;
      dayIdx = d.dayIdx; s = d.segStartMin; e = end;
    }
    el.style.transform = `translate3d(${dayIdx * g.colW}px, ${(s / 60) * hourPx}px, 0)`;
    el.style.width = `${g.colW - 6}px`;
    el.style.height = `${Math.max(((e - s) / 60) * hourPx, 18)}px`;
    if (previewLabel.current) previewLabel.current.textContent = fmtTimeRange(atMinutes(days[dayIdx]!, s), atMinutes(days[dayIdx]!, e), locale);
  }, [geo, hourPx, days, locale]);

  const schedule = () => { if (!raf.current) raf.current = requestAnimationFrame(paint); };

  // While a touch drag runs, the page must not scroll (non-passive touchmove).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const stop = (e: TouchEvent) => { if (drag.current) e.preventDefault(); };
    el.addEventListener("touchmove", stop, { passive: false });
    return () => el.removeEventListener("touchmove", stop);
  }, []);

  const begin = (d: Drag, x: number, y: number, target: Element) => {
    drag.current = d;
    lastPt.current = { x, y };
    if (d.kind !== "create") { srcEl.current = target.closest("[data-cal-item]"); srcEl.current?.setAttribute("data-src", d.kind); }
    try { (target as HTMLElement).setPointerCapture(d.pointerId); } catch { /* not capturable */ }
    setDragging(d.kind);
    requestAnimationFrame(paint);
  };

  const onColDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("[data-cal-item],[data-cal-draft]")) return;
    const g = geo(e.clientX, e.clientY);
    const start = { kind: "create" as const, dayIdx: g.dayIdx, a: g.min, b: g.min, pointerId: e.pointerId };
    const target = e.currentTarget;
    if (e.pointerType === "mouse") { e.preventDefault(); begin(start, e.clientX, e.clientY, target); return; }
    // Touch: a tap makes a default-length draft; a long press starts a drag-create.
    const x0 = e.clientX, y0 = e.clientY;
    pressTimer.current = setTimeout(() => { pressTimer.current = null; navigator.vibrate?.(8); begin(start, x0, y0, target); }, LONG_PRESS_MS);
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", cancel); window.removeEventListener("pointermove", mv);
      if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null; if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 8) { const rg = createRange(g.min, g.min, settings.defaultDurationMin); setDraft({ dayIdx: g.dayIdx, startMin: rg.startMin, endMin: rg.endMin }); } }
    };
    const cancel = () => { if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null; } window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", cancel); window.removeEventListener("pointermove", mv); };
    const mv = (ev: PointerEvent) => { if (pressTimer.current && Math.hypot(ev.clientX - x0, ev.clientY - y0) > 8) cancel(); };
    window.addEventListener("pointerup", up); window.addEventListener("pointercancel", cancel); window.addEventListener("pointermove", mv);
  };

  const onItemDown = (e: ReactPointerEvent<HTMLElement>, ev: EventDto, segStart: number, segEnd: number, dayIdx: number, resize: boolean) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (!ev.editable) return;
    const g = geo(e.clientX, e.clientY);
    const sp = eventSpan(ev);
    const d: Drag = {
      kind: resize ? "resize" : "move", ev, dayIdx, startMin: minutesOfDay(sp.start), durMin: (sp.end - sp.start) / MIN, grabMin: g.min - segStart,
      deltaMin: 0, deltaDays: 0, dup: e.altKey, pointerId: e.pointerId, moved: false, segStartMin: segStart, segEndMin: segEnd,
    };
    const target = e.currentTarget;
    const x0 = e.clientX, y0 = e.clientY;
    if (e.pointerType === "mouse") {
      // Becomes a drag after a few pixels; a plain click opens the event.
      const mv = (m: PointerEvent) => {
        if (Math.hypot(m.clientX - x0, m.clientY - y0) < MOVE_SLOP) return;
        window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up0);
        begin(d, m.clientX, m.clientY, target);
      };
      const up0 = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up0); };
      window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up0);
      return;
    }
    pressTimer.current = setTimeout(() => { pressTimer.current = null; navigator.vibrate?.(8); begin(d, x0, y0, target); }, LONG_PRESS_MS);
    const cancel = () => { if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null; } window.removeEventListener("pointermove", mv2); window.removeEventListener("pointerup", cancel); window.removeEventListener("pointercancel", cancel); };
    const mv2 = (m: PointerEvent) => { if (pressTimer.current && Math.hypot(m.clientX - x0, m.clientY - y0) > 8) cancel(); };
    window.addEventListener("pointermove", mv2); window.addEventListener("pointerup", cancel); window.addEventListener("pointercancel", cancel);
  };

  const onMove = (e: ReactPointerEvent) => {
    if (!drag.current || e.pointerId !== drag.current.pointerId) return;
    lastPt.current = { x: e.clientX, y: e.clientY };
    if (drag.current.kind === "move") drag.current.dup = e.altKey || drag.current.dup;
    schedule();
  };
  const finish = (e: ReactPointerEvent, cancelled = false) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    drag.current = null;
    srcEl.current?.removeAttribute("data-src"); srcEl.current = null;
    if (raf.current) { cancelAnimationFrame(raf.current); raf.current = 0; }
    lastPt.current = { x: e.clientX, y: e.clientY };
    setDragging(null);
    if (cancelled) return;
    if (d.kind === "create") {
      const rg = createRange(d.a, clamp(geo(e.clientX, e.clientY).min, 0, DAY_MIN), settings.defaultDurationMin);
      setDraft({ dayIdx: d.dayIdx, startMin: rg.startMin, endMin: rg.endMin });
      return;
    }
    if (!d.moved) return;
    lastDragEnd.current = Date.now();
    const sp = eventSpan(d.ev);
    if (d.kind === "move") {
      const r = moveBy(sp.start, sp.end, d.deltaMin, d.deltaDays);
      p.onMove(d.ev, new Date(r.start), new Date(r.end), d.dup);
    } else {
      const end = resizeTo(sp.start, d.segEndMin + d.deltaMin, +startOfDay(days[d.dayIdx]!));
      p.onMove(d.ev, new Date(sp.start), new Date(end), false);
    }
  };
  const onKeyEsc = useCallback((e: KeyboardEvent) => {
    if (e.key === "Escape" && drag.current) { drag.current = null; srcEl.current?.removeAttribute("data-src"); srcEl.current = null; setDragging(null); }
  }, []);
  useEffect(() => { window.addEventListener("keydown", onKeyEsc); return () => window.removeEventListener("keydown", onKeyEsc); }, [onKeyEsc]);

  // ---------- keyboard on a focused event: ↑/↓ move 15 min, ⇧↑/⇧↓ resize, Alt+←/→ move a day ----------
  const onItemKey = (e: ReactKeyboardEvent, ev: EventDto) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); p.onOpen(ev); return; }
    if (!ev.editable) return;
    const sp = eventSpan(ev);
    let r: { start: number; end: number } | null = null;
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.metaKey && !e.ctrlKey) {
      const dir = e.key === "ArrowUp" ? -SNAP_MIN : SNAP_MIN;
      r = e.shiftKey ? { start: sp.start, end: Math.max(sp.start + 15 * MIN, sp.end + dir * MIN) } : { start: sp.start + dir * MIN, end: sp.end + dir * MIN };
    } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && e.altKey) {
      r = { start: +addDays(sp.start, e.key === "ArrowLeft" ? -1 : 1), end: +addDays(sp.end, e.key === "ArrowLeft" ? -1 : 1) };
    }
    if (r) { e.preventDefault(); e.stopPropagation(); p.onMove(ev, new Date(r.start), new Date(r.end), false); }
  };

  // ---------- todo drop (HTML5 DnD from the Today panel) ----------
  const onDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(TODO_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    const g = geo(e.clientX, e.clientY);
    const min = clamp(snap(g.min - 15), 0, DAY_MIN - 30);
    if (!todoOver || todoOver.dayIdx !== g.dayIdx || todoOver.min !== min) setTodoOver({ dayIdx: g.dayIdx, min });
  };
  const onDrop = (e: React.DragEvent) => {
    const id = e.dataTransfer.getData(TODO_MIME);
    setTodoOver(null);
    if (!id) return;
    e.preventDefault();
    const g = geo(e.clientX, e.clientY);
    p.onDropTodo(id, atMinutes(days[g.dayIdx]!, clamp(snap(g.min - 15), 0, DAY_MIN - 30)));
  };

  const totalH = 24 * hourPx;
  const hours = Array.from({ length: 24 }, (_, h) => h);
  const nowMin = minutesOfDay(now);
  const gutter = compact ? 48 : 56;
  const style = { ["--hour" as string]: `${hourPx}px`, ["--cal-gutter" as string]: `${gutter}px`, ["--days" as string]: days.length } as CSSProperties;

  // GridItem is memoized: hand it handlers with a stable identity (they call the latest closures), so drag start,
  // the 30 s clock tick and page state changes re-render only the items whose data changed, not all 300.
  const latest = useRef({ onItemDown, onItemKey, openGuard, p });
  latest.current = { onItemDown, onItemKey, openGuard, p };
  const stable = useMemo(() => ({
    down: (...a: Parameters<typeof onItemDown>) => latest.current.onItemDown(...a),
    key: (e: ReactKeyboardEvent, ev: EventDto) => latest.current.onItemKey(e, ev),
    open: (ev: EventDto) => latest.current.openGuard(ev),
    automation: (id: string) => latest.current.p.onOpenAutomation(id),
    accept: (g: Ghost) => latest.current.p.onAcceptGhost(g),
    discard: (g: Ghost) => latest.current.p.onDiscardGhost(g),
  }), []);

  return (
    <div className="cal-grid" style={style} data-dragging={dragging ?? undefined}>
      {/* Day headers */}
      <div className="cal-grid-head">
        <div className="cal-gutter cal-tz" title={p.tzLabel}>{p.tzLabel}</div>
        {days.map((d) => {
          const today = isSameDay(d, now);
          return (
            <div key={dayKey(d)} className="cal-dayhead" data-today={today || undefined} data-weekend={!workDays.has(d.getDay()) || undefined}>
              <button type="button" className="cal-dayhead-btn" onClick={() => p.onPickDay(d)} aria-label={d.toLocaleDateString(locale, { weekday: "long", month: "long", day: "numeric" })}>
                <span className="cal-dayhead-dow">{fmtWeekday(d, locale, compact && days.length > 3 ? "narrow" : "short")}</span>
                <span className="cal-dayhead-num">{fmtDayNum(d, locale)}</span>
              </button>
            </div>
          );
        })}
      </div>
      {/* All-day lane */}
      {laneRowsN > 0 && (
        <div className="cal-lane" style={{ ["--rows" as string]: laneMax }}>
          <div className="cal-gutter cal-lane-label">
            {laneRowsN > 2 ? (
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => setLaneOpen((o) => !o)} aria-expanded={laneOpen} aria-label={laneOpen ? t("lessAllDay") : t("moreAllDay", { count: laneRowsN - 2 })}>
                <Icon name={laneOpen ? "up" : "down"} className="size-4" />
              </button>
            ) : <span>{t("allDay")}</span>}
          </div>
          <div className="cal-lane-body">
            {lane.filter((r) => r.row < laneMax).map((r) => {
              const ev = (r.item as unknown as { ev: EventDto }).ev;
              const c = colorOf(ev, cals);
              return (
                <button
                  key={ev.id} type="button" data-cal-item className="cal-lane-item" data-pending={ev.syncState !== "synced" || undefined}
                  style={{ gridColumn: `${r.startCol + 1} / ${r.endCol + 2}`, gridRow: r.row + 1, ["--c" as string]: c }}
                  onClick={() => p.onOpen(ev)} aria-label={`${ev.title}, ${t("allDay")}`}
                >
                  <span className="truncate">{ev.title}</span>
                  {ev.syncState !== "synced" && <SyncDot state={ev.syncState} t={t} />}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {/* Hours */}
      <div ref={scrollRef} className="cal-scroll" role="region" tabIndex={0} aria-label={t("gridLabel")} onPointerMove={onMove} onPointerUp={(e) => finish(e)} onPointerCancel={(e) => finish(e, true)}>
        <div className="cal-body" style={{ height: totalH }}>
          <div className="cal-gutter cal-hours" aria-hidden>
            {hours.map((h) => h > 0 && <span key={h} style={{ top: h * hourPx }}>{fmtHour(atMinutes(days[0]!, h * 60), locale)}</span>)}
          </div>
          <div ref={colsRef} className="cal-cols" onPointerDown={onColDown} onDragOver={onDragOver} onDragLeave={() => setTodoOver(null)} onDrop={onDrop}>
            {days.map((d, di) => {
              const { items, placed, conflicts } = perDay[di]!;
              const off = !workDays.has(d.getDay());
              const isToday = isSameDay(d, now);
              return (
                <div key={dayKey(d)} className="cal-col" role="group" aria-label={d.toLocaleDateString(locale, { weekday: "long", month: "long", day: "numeric" })} data-off={off || undefined}>
                  {!off && <><span className="cal-offhours" style={{ top: 0, height: (workStart / 60) * hourPx }} aria-hidden /><span className="cal-offhours" style={{ top: (workEnd / 60) * hourPx, bottom: 0 }} aria-hidden /></>}
                  {items.map((it) => (
                    <GridItem
                      key={it.key} it={it} pl={placed.get(it.key)!} hourPx={hourPx} cals={cals} locale={locale} t={t} dayIdx={di}
                      conflict={conflicts.has(it.key)} selected={it.ev?.id === p.selectedId} compact={compact}
                      onDown={stable.down} onKey={stable.key} onOpen={stable.open} onAutomation={stable.automation} onAccept={stable.accept} onDiscard={stable.discard}
                    />
                  ))}
                  {isToday && <div className="cal-now" style={{ top: (nowMin / 60) * hourPx }} aria-hidden><span /></div>}
                  {todoOver?.dayIdx === di && (
                    <div className="cal-drop" style={{ top: (todoOver.min / 60) * hourPx, height: hourPx / 2 }} aria-hidden>{fmtTime(atMinutes(d, todoOver.min), locale)}</div>
                  )}
                  {draft?.dayIdx === di && (
                    <InlineDraft
                      key={`${draft.startMin}-${draft.endMin}`} top={(draft.startMin / 60) * hourPx} height={((draft.endMin - draft.startMin) / 60) * hourPx}
                      label={fmtTimeRange(atMinutes(d, draft.startMin), atMinutes(d, draft.endMin), locale)} t={t}
                      onCancel={() => setDraft(null)}
                      onSave={(title) => { setDraft(null); p.onCreate(atMinutes(d, draft.startMin), atMinutes(d, draft.endMin), title); }}
                      onMore={(title) => { setDraft(null); p.onCreateDetailed(atMinutes(d, draft.startMin), atMinutes(d, draft.endMin), title); }}
                    />
                  )}
                </div>
              );
            })}
            <div ref={previewRef} className="cal-preview" hidden={!dragging} aria-hidden><span ref={previewLabel} /></div>
          </div>
        </div>
      </div>
    </div>
  );
});

function SyncDot({ state, t }: { state: EventDto["syncState"]; t: Props["t"] }) {
  return <span className="cal-sync" data-state={state} role="img" aria-label={state === "error" ? t("syncError") : t("syncing")} title={state === "error" ? t("syncError") : t("syncing")} />;
}

const GridItem = memo(function GridItem({ it, pl, hourPx, cals, locale, t, dayIdx, conflict, selected, compact, onDown, onKey, onOpen, onAutomation, onAccept, onDiscard }: {
  it: { key: string; kind: "event" | "ai" | "ghost"; ev?: EventDto; occ?: AiOccurrenceDto; ghost?: Ghost; startMin: number; endMin: number; startsBefore: boolean; endsAfter: boolean };
  pl: Placed; hourPx: number; cals: Map<string, CalendarDto>; locale?: string; t: Props["t"]; dayIdx: number; conflict: boolean; selected: boolean; compact: boolean;
  onDown: (e: ReactPointerEvent<HTMLElement>, ev: EventDto, s: number, en: number, dayIdx: number, resize: boolean) => void;
  onKey: (e: ReactKeyboardEvent, ev: EventDto) => void; onOpen: (e: EventDto) => void; onAutomation: (id: string) => void; onAccept: (g: Ghost) => void; onDiscard: (g: Ghost) => void;
}) {
  const top = (it.startMin / 60) * hourPx;
  const h = Math.max(((it.endMin - it.startMin) / 60) * hourPx - 2, it.kind === "ai" ? 20 : 18);
  const gap = 2;
  // Overlaps cascade (as in Google Calendar): an item that isn't in the last column reaches 1.7 columns to the right and
  // later columns sit on top, so three overlapping meetings in a narrow week column still show readable titles.
  const widthFrac = pl.cols > 1 && pl.col + pl.span < pl.cols ? Math.min((pl.cols - pl.col) / pl.cols, (pl.span * 1.7) / pl.cols) : pl.span / pl.cols;
  const style: CSSProperties = {
    top, height: h,
    insetInlineStart: `calc(${(pl.col / pl.cols) * 100}% + ${gap}px)`,
    width: `calc(${widthFrac * 100}% - ${gap * 2}px)`,
    ...(pl.cols > 1 ? { zIndex: 1 + pl.col } : {}),
  };
  const short = h < 34;
  if (it.kind === "ai") {
    const o = it.occ!;
    return (
      <button type="button" data-cal-item className="cal-ai" style={style} onClick={() => onAutomation(o.automationId)} title={`${o.name} · ${o.triggerText}`}
        aria-label={t("aiTask", { name: o.name, time: fmtTime(Date.parse(o.at), locale) })}>
        <Icon name="sparkle" className="size-3 shrink-0" />
        <span className="truncate">{o.name}</span>
      </button>
    );
  }
  if (it.kind === "ghost") {
    const g = it.ghost!;
    return (
      <div data-cal-item className="cal-ghost vx-pop" data-short={short || undefined} style={style} role="group" aria-label={t("ghostLabel", { title: g.title, time: fmtTimeRange(Date.parse(g.start), Date.parse(g.end), locale) })}>
        <div className="min-w-0 flex-1">
          <p className="cal-ev-title"><Icon name="sparkle" className="me-1 inline size-3 align-[-2px]" />{g.title}</p>
          {!short && <p className="cal-ev-time">{fmtTimeRange(Date.parse(g.start), Date.parse(g.end), locale)}</p>}
        </div>
        <div className="cal-ghost-actions">
          <button type="button" className="icon-btn icon-btn-sm" onClick={() => onAccept(g)} aria-label={t("accept")} title={t("accept")}><Icon name="check" className="size-3.5" strokeWidth={2.4} /></button>
          <button type="button" className="icon-btn icon-btn-sm" onClick={() => onDiscard(g)} aria-label={t("discard")} title={t("discard")}><Icon name="x" className="size-3.5" strokeWidth={2.4} /></button>
        </div>
      </div>
    );
  }
  const ev = it.ev!;
  const c = colorOf(ev, cals);
  const cal = cals.get(ev.calendarId);
  const sp = { start: Date.parse(ev.start), end: Date.parse(ev.end) };
  const time = fmtTimeRange(sp.start, sp.end, locale);
  const declined = ev.myResponse === "declined";
  const tentative = ev.myResponse === "tentative" || ev.myResponse === "needsAction";
  return (
    <div
      data-cal-item role="button" tabIndex={0} className="cal-ev" style={{ ...style, ["--c" as string]: c }}
      data-selected={selected || undefined} data-conflict={conflict || undefined} data-declined={declined || undefined} data-tentative={tentative || undefined}
      data-short={short || undefined} data-tall={h >= 64 || undefined} data-readonly={!ev.editable || undefined} data-cut-top={it.startsBefore || undefined} data-cut-bottom={it.endsAfter || undefined}
      aria-label={`${ev.title}, ${time}${cal ? `, ${cal.name}` : ""}${conflict ? `, ${t("conflict")}` : ""}`}
      onPointerDown={(e) => onDown(e, ev, it.startMin, it.endMin, dayIdx, false)}
      onClick={() => onOpen(ev)}
      onKeyDown={(e) => onKey(e, ev)}
    >
      <p className="cal-ev-title">
        {ev.todoId && <Icon name="check-circle" className="me-0.5 inline size-3 align-[-2px] opacity-70" />}
        {ev.title || t("untitled")}{short && !compact && <span className="cal-ev-time-inline">{fmtTime(sp.start, locale)}</span>}
      </p>
      {!short && <p className="cal-ev-time">{time}</p>}
      {!short && h > 56 && ev.location && <p className="cal-ev-meta truncate">{ev.location}</p>}
      {ev.syncState !== "synced" && <SyncDot state={ev.syncState} t={t} />}
      {ev.editable && !it.endsAfter && <span className="cal-ev-resize" onPointerDown={(e) => onDown(e, ev, it.startMin, it.endMin, dayIdx, true)} aria-hidden />}
    </div>
  );
});

/** The narrowest the inline box gets: room for the time and "More options" on one line. */
const DRAFT_MIN = 236;

/** The inline title field for a new event (Enter saves, Esc cancels, "More" opens the drawer). */
function InlineDraft({ top, height, label, t, onSave, onCancel, onMore }: { top: number; height: number; label: string; t: Props["t"]; onSave: (title: string) => void; onCancel: () => void; onMore: (title: string) => void }) {
  const [v, setV] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  // In a narrow day column the box is wider than its column: it starts at the column and stays inside the grid.
  const [box, setBox] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const col = wrap.current?.parentElement, cols = wrap.current?.closest<HTMLElement>(".cal-cols");
    if (!col || !cols) return;
    const c = col.getBoundingClientRect(), g = cols.getBoundingClientRect();
    const width = Math.max(c.width - 4, Math.min(DRAFT_MIN, g.width - 4));
    if (width <= c.width - 4) return;
    const want = getComputedStyle(col).direction === "rtl" ? c.right - 2 - width : c.left + 2;
    setBox({ left: Math.min(Math.max(want, g.left + 2), g.right - 2 - width) - c.left, width });
  }, []);
  useEffect(() => { ref.current?.focus({ preventScroll: true }); ref.current?.scrollIntoView({ block: "nearest", behavior: scrollBehavior() }); }, []);
  return (
    <div ref={wrap} data-cal-draft className="cal-draft vx-pop" style={{ top, minHeight: Math.max(height, 64), ...(box && { left: box.left, right: "auto", width: box.width }) }} onPointerDown={(e) => e.stopPropagation()}
      // A press on the box keeps the cursor in the title. Safari does not focus a pressed button, so the field's blur
      // (which saves or cancels) came before the click and "More options" closed the box instead of opening the form.
      onMouseDown={(e) => { if (e.target !== ref.current) e.preventDefault(); }}>
      <input
        ref={ref} value={v} onChange={(e) => setV(e.target.value)} placeholder={t("newEventPlaceholder")} aria-label={t("newEventTitle", { time: label })} className="cal-draft-input" enterKeyHint="done"
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onSave(v.trim() || t("untitled")); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onCancel(); } }}
        onBlur={(e) => { if (!e.relatedTarget || !(e.currentTarget.parentElement?.contains(e.relatedTarget as Node))) { if (v.trim()) onSave(v.trim()); else onCancel(); } }}
      />
      <div className="cal-draft-row">
        <span className="cal-draft-time">{label}</span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onMore(v.trim())}>{t("moreOptions")}</button>
      </div>
    </div>
  );
}
