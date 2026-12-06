"use client";
// Month grid (6 weeks) and the mini month of the sidebar. Month: multi-day items as bars per week row, timed events as
// dot + time lines, "+N more" opens that day; drag a pill to another day to move it (keeps its time). Touch: a long press
// (350 ms) picks the pill up and stops the page from scrolling, like the time grid.
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { AiOccurrenceDto, CalendarDto, EventDto } from "@hermes/protocol";
import { Icon } from "../app/icons";
import { addDays, addMonths, dayKey, fmtDayNum, fmtMonthYear, fmtTime, fmtWeekday, isSameDay, monthGrid, startOfDay, startOfMonth } from "./dates";
import { eventSpan, inAllDayLane, laneRows } from "./layout";

type T = (k: string, v?: Record<string, string | number>) => string;

export const MonthView = memo(function MonthView({ anchor, weekStart, events, occurrences, calendars, locale, t, onOpen, onPickDay, onCreateDay, onMoveDay, onOpenAutomation, compact }: {
  anchor: Date; weekStart: number; events: EventDto[]; occurrences: AiOccurrenceDto[]; calendars: CalendarDto[]; locale?: string; t: T; compact: boolean;
  onOpen: (e: EventDto) => void; onPickDay: (d: Date) => void; onCreateDay: (d: Date) => void; onMoveDay: (e: EventDto, days: number) => void; onOpenAutomation: (id: string) => void;
}) {
  const days = useMemo(() => monthGrid(anchor, weekStart), [anchor, weekStart]);
  const weeks = useMemo(() => Array.from({ length: 6 }, (_, w) => days.slice(w * 7, w * 7 + 7)), [days]);
  const cals = useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars]);
  const month = anchor.getMonth();
  const now = new Date();
  const maxLines = compact ? 2 : 3;
  const [dragId, setDragId] = useState<string | null>(null);
  const dragRef = useRef<{ ev: EventDto; from: string; pointerId: number; moved: boolean; x: number; y: number } | null>(null);
  const [overDay, setOverDay] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // While a touch drag runs, the page must not scroll (non-passive touchmove).
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const stop = (e: TouchEvent) => { if (dragRef.current?.moved) e.preventDefault(); };
    el.addEventListener("touchmove", stop, { passive: false });
    return () => { el.removeEventListener("touchmove", stop); if (pressTimer.current) clearTimeout(pressTimer.current); };
  }, []);

  const dayAt = (x: number, y: number) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>("[data-day]")?.dataset.day ?? null;
  const down = (e: React.PointerEvent, ev: EventDto, from: string) => {
    if (e.button !== 0 || !ev.editable) return;
    if (e.pointerType === "mouse") { dragRef.current = { ev, from, pointerId: e.pointerId, moved: false, x: e.clientX, y: e.clientY }; return; }
    const target = e.currentTarget as HTMLElement;
    const x0 = e.clientX, y0 = e.clientY, pointerId = e.pointerId;
    const cancel = () => { if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null; } window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", cancel); window.removeEventListener("pointercancel", cancel); };
    const mv = (m: PointerEvent) => { if (pressTimer.current && Math.hypot(m.clientX - x0, m.clientY - y0) > 8) cancel(); };
    pressTimer.current = setTimeout(() => {
      pressTimer.current = null;
      window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", cancel); window.removeEventListener("pointercancel", cancel);
      navigator.vibrate?.(8);
      dragRef.current = { ev, from, pointerId, moved: true, x: x0, y: y0 };
      try { target.setPointerCapture(pointerId); } catch { /* not capturable */ }
      setDragId(ev.id); setOverDay(from);
    }, 350);
    window.addEventListener("pointermove", mv); window.addEventListener("pointerup", cancel); window.addEventListener("pointercancel", cancel);
  };
  const move = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
    if (!d.moved) { d.moved = true; setDragId(d.ev.id); }
    const k = dayAt(e.clientX, e.clientY);
    if (k !== overDay) setOverDay(k);
  };
  const up = (e: React.PointerEvent) => {
    const d = dragRef.current;
    dragRef.current = null;
    setDragId(null); setOverDay(null);
    if (!d?.moved) return;
    const k = dayAt(e.clientX, e.clientY);
    if (!k || k === d.from) return;
    const diff = Math.round((+new Date(`${k}T12:00:00`) - +new Date(`${d.from}T12:00:00`)) / 86_400_000);
    suppress.current = Date.now();
    onMoveDay(d.ev, diff);
  };
  const suppress = useRef(0);
  const open = (ev: EventDto) => { if (Date.now() - suppress.current > 250) onOpen(ev); };

  return (
    <div ref={rootRef} className="cal-month" role="grid" onContextMenu={(e) => { if (dragRef.current?.moved) e.preventDefault(); }} aria-label={fmtMonthYear(anchor, locale)} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { dragRef.current = null; setDragId(null); setOverDay(null); }} data-dragging={dragId ? "move" : undefined}>
      <div className="cal-month-head" role="row">
        {weeks[0]!.map((d) => <div key={d.getDay()} role="columnheader" className="cal-month-dow" data-weekend={d.getDay() % 6 === 0 || undefined}>{fmtWeekday(d, locale, compact ? "narrow" : "short")}</div>)}
      </div>
      <div className="cal-month-body">
        {weeks.map((week) => {
          const ws = +startOfDay(week[0]!), we = +addDays(week[6]!, 1);
          const bars = laneRows(events.filter((e) => inAllDayLane(e)).map((e) => ({ ...eventSpan(e), id: e.id, ev: e })), week);
          const barRows = bars.reduce((m, b) => Math.max(m, b.row + 1), 0);
          const shownBars = Math.min(barRows, maxLines);
          return (
            <div key={dayKey(week[0]!)} className="cal-week" role="row">
              {week.map((d, i) => {
                const k = dayKey(d);
                const dayEvents = events.filter((e) => !inAllDayLane(e) && isSameDay(Date.parse(e.start), d)).sort((a, b) => a.start.localeCompare(b.start));
                const dayAi = occurrences.filter((o) => isSameDay(Date.parse(o.at), d));
                const hiddenBars = bars.filter((b) => b.row >= shownBars && b.startCol <= i && b.endCol >= i).length;
                const room = Math.max(0, maxLines - shownBars);
                const lines: Array<{ e?: EventDto; o?: AiOccurrenceDto }> = [...dayEvents.map((e) => ({ e })), ...dayAi.map((o) => ({ o }))];
                const shown = lines.slice(0, lines.length > room ? Math.max(0, room - 1) : room);
                const more = lines.length - shown.length + hiddenBars;
                return (
                  <div
                    key={k} data-day={k} role="gridcell" className="cal-mcell" data-out={d.getMonth() !== month || undefined} data-weekend={d.getDay() % 6 === 0 || undefined} data-over={overDay === k || undefined}
                    onDoubleClick={() => onCreateDay(d)} aria-label={d.toLocaleDateString(locale, { weekday: "long", month: "long", day: "numeric" })}
                  >
                    <button type="button" className="cal-mnum" data-today={isSameDay(d, now) || undefined} onClick={() => onPickDay(d)} aria-label={t("openDay", { day: d.toLocaleDateString(locale, { weekday: "long", month: "long", day: "numeric" }) })}>{fmtDayNum(d, locale)}</button>
                    <div className="cal-mlines" style={{ paddingTop: `calc(${shownBars} * var(--bar))` }}>
                      {shown.map((l) => l.e ? (
                        <button key={l.e.id} type="button" className="cal-mline" data-src={dragId === l.e.id ? "move" : undefined} data-pending={l.e.syncState !== "synced" || undefined}
                          style={{ ["--c" as string]: l.e.color ?? cals.get(l.e.calendarId)?.color ?? "#7b6cf2" } as CSSProperties}
                          onPointerDown={(ev) => down(ev, l.e!, k)} onClick={() => open(l.e!)} aria-label={`${l.e.title}, ${fmtTime(Date.parse(l.e.start), locale)}`}>
                          <span className="cal-mdot" aria-hidden />
                          {!compact && <span className="cal-mtime">{fmtTime(Date.parse(l.e.start), locale)}</span>}
                          <span className="truncate">{l.e.title || t("untitled")}</span>
                        </button>
                      ) : (
                        <button key={`${l.o!.automationId}${l.o!.at}`} type="button" className="cal-mline cal-mline-ai" onClick={() => onOpenAutomation(l.o!.automationId)} aria-label={t("aiTask", { name: l.o!.name, time: fmtTime(Date.parse(l.o!.at), locale) })}>
                          <Icon name="sparkle" />
                          <span className="truncate">{l.o!.name}</span>
                        </button>
                      ))}
                      {more > 0 && <button type="button" className="cal-mmore" onClick={() => onPickDay(d)}>{t("more", { count: more })}</button>}
                    </div>
                  </div>
                );
              })}
              <div className="cal-wbars" aria-hidden={false}>
                {bars.filter((b) => b.row < shownBars).map((b) => {
                  const ev = (b.item as unknown as { ev: EventDto }).ev;
                  const cut = { l: eventSpan(ev).start < ws, r: eventSpan(ev).end > we };
                  return (
                    <button key={ev.id} type="button" className="cal-wbar" data-cut-l={cut.l || undefined} data-cut-r={cut.r || undefined}
                      style={{ gridColumn: `${b.startCol + 1} / ${b.endCol + 2}`, gridRow: b.row + 1, ["--c" as string]: ev.color ?? cals.get(ev.calendarId)?.color ?? "#7b6cf2" } as CSSProperties}
                      onClick={() => open(ev)} aria-label={`${ev.title}, ${t("allDay")}`}>
                      <span className="truncate">{ev.title}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});

/** Side column mini month: the visible range as a quiet band, today as an ink circle, arrows to page months. */
export const MiniMonth = memo(function MiniMonth({ anchor, weekStart, range, locale, t, onPick }: {
  anchor: Date; weekStart: number; range: { from: Date; to: Date }; locale?: string; t: T; onPick: (d: Date) => void;
}) {
  const [month, setMonth] = useState(() => startOfMonth(anchor));
  const key = dayKey(startOfMonth(anchor));
  const lastKey = useRef(key);
  if (lastKey.current !== key) { lastKey.current = key; if (dayKey(month) !== key) setMonth(startOfMonth(anchor)); }
  const days = monthGrid(month, weekStart);
  const now = new Date();
  return (
    <div className="cal-mini">
      <div className="cal-mini-head">
        <span className="cal-mini-title">{fmtMonthYear(month, locale)}</span>
        <button type="button" className="icon-btn icon-btn-sm" onClick={() => setMonth(addMonths(month, -1))} aria-label={t("prevMonth")}><Icon name="chevron-left" className="size-4 rtl:-scale-x-100" /></button>
        <button type="button" className="icon-btn icon-btn-sm" onClick={() => setMonth(addMonths(month, 1))} aria-label={t("nextMonth")}><Icon name="chevron-right" className="size-4 rtl:-scale-x-100" /></button>
      </div>
      <div className="cal-mini-grid" role="group" aria-label={fmtMonthYear(month, locale)}>
        {days.slice(0, 7).map((d) => <span key={`h${d.getDay()}`} className="cal-mini-dow" aria-hidden>{fmtWeekday(d, locale, "narrow")}</span>)}
        {days.map((d) => {
          const inRange = +d >= +range.from && +d < +range.to;
          return (
            <button
              key={dayKey(d)} type="button" className="cal-mini-day" data-out={d.getMonth() !== month.getMonth() || undefined} data-range={inRange || undefined}
              data-today={isSameDay(d, now) || undefined} aria-current={isSameDay(d, now) ? "date" : undefined} aria-pressed={inRange}
              onClick={() => onPick(d)} aria-label={d.toLocaleDateString(locale, { weekday: "long", month: "long", day: "numeric" })}
            >
              <span>{fmtDayNum(d, locale)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
});

