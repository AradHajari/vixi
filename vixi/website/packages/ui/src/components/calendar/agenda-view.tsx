"use client";
// Agenda: a list of days with their events, windowed (only rows near the viewport mount), so months of events scroll at
// 60 fps. Rows have fixed heights (day header 40, event 60) so the window math needs no measuring and nothing shifts.
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { AiOccurrenceDto, CalendarDto, EventDto } from "@hermes/protocol";
import { Icon } from "../app/icons";
import { addDays, dayKey, fmtLongDay, fmtTime, fmtTimeRange, isSameDay, startOfDay } from "./dates";
import { eventSpan, inAllDayLane } from "./layout";

type T = (k: string, v?: Record<string, string | number>) => string;
type Row = { k: string; kind: "day"; d: Date; empty: boolean } | { k: string; kind: "ev"; e: EventDto; d: Date } | { k: string; kind: "ai"; o: AiOccurrenceDto } | { k: string; kind: "empty"; d: Date };
const H = { day: 40, ev: 60, ai: 44, empty: 44 } as const;

export const AgendaView = memo(function AgendaView({ from, days, events, occurrences, calendars, locale, t, onOpen, onOpenAutomation, onCreateDay, onNearEnd }: {
  from: Date; days: number; events: EventDto[]; occurrences: AiOccurrenceDto[]; calendars: CalendarDto[]; locale?: string; t: T;
  onOpen: (e: EventDto) => void; onOpenAutomation: (id: string) => void; onCreateDay: (d: Date) => void; onNearEnd: () => void;
}) {
  const cals = useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars]);
  const rows = useMemo(() => {
    const out: Row[] = [];
    const now = new Date();
    for (let i = 0; i < days; i++) {
      const d = addDays(from, i);
      const s = +startOfDay(d), e = +addDays(d, 1);
      const evs = events.filter((x) => { const sp = eventSpan(x); return sp.start < e && sp.end > s && (inAllDayLane(x) || sp.start >= s || i === 0); })
        .sort((a, b) => Number(inAllDayLane(b)) - Number(inAllDayLane(a)) || a.start.localeCompare(b.start));
      const ai = occurrences.filter((o) => isSameDay(Date.parse(o.at), d));
      const today = isSameDay(d, now);
      // Quiet days collapse into the next header, except today (always shown so "now" has a place).
      if (!evs.length && !ai.length && !today) continue;
      out.push({ k: `d${dayKey(d)}`, kind: "day", d, empty: !evs.length && !ai.length });
      // One timeline: all-day first, then timed events and AI runs merged by start.
      const items: Array<{ at: number; row: Row }> = [
        ...evs.map((x) => ({ at: inAllDayLane(x) ? -Infinity : Date.parse(x.start), row: { k: `e${x.id}${dayKey(d)}`, kind: "ev", e: x, d } as Row })),
        ...ai.map((o) => ({ at: Date.parse(o.at), row: { k: `a${o.automationId}${o.at}`, kind: "ai", o } as Row })),
      ].sort((a, b) => a.at - b.at);
      for (const it of items) out.push(it.row);
      if (!evs.length && !ai.length) out.push({ k: `n${dayKey(d)}`, kind: "empty", d });
    }
    return out;
  }, [from, days, events, occurrences]);
  const offsets = useMemo(() => { let y = 0; return rows.map((r) => { const o = y; y += H[r.kind]; return o; }).concat([y]); }, [rows]);
  const total = offsets[offsets.length - 1]!;
  const ref = useRef<HTMLDivElement>(null);
  const [win, setWin] = useState({ top: 0, h: 800 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const on = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; setWin({ top: el.scrollTop, h: el.clientHeight }); if (el.scrollTop + el.clientHeight > el.scrollHeight - 600) onNearEnd(); }); };
    on();
    el.addEventListener("scroll", on, { passive: true });
    const ro = new ResizeObserver(on); ro.observe(el);
    return () => { el.removeEventListener("scroll", on); ro.disconnect(); cancelAnimationFrame(raf); };
  }, [onNearEnd]);
  // Binary search the first visible row; render ±6 rows of slack.
  let lo = 0, hi = rows.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (offsets[m + 1]! <= win.top) lo = m + 1; else hi = m; }
  const first = Math.max(0, lo - 6);
  let last = first;
  while (last < rows.length && offsets[last]! < win.top + win.h + 400) last++;
  const now = Date.now();

  if (!rows.length) return null;
  return (
    <div ref={ref} className="cal-agenda" role="list" aria-label={t("agendaLabel")}>
      <div className="cal-agenda-inner" style={{ height: total }}>
        {rows.slice(first, last).map((r, i) => {
          const style: CSSProperties = { position: "absolute", insetInline: 0, top: offsets[first + i], height: H[r.kind] };
          if (r.kind === "day") return (
            <div key={r.k} role="listitem" style={style} className="cal-ag-day" data-today={isSameDay(r.d, now) || undefined}>
              <span>{fmtLongDay(r.d, locale)}</span>
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => onCreateDay(r.d)} aria-label={t("newOn", { day: fmtLongDay(r.d, locale) })}><Icon name="plus" className="size-4" /></button>
            </div>
          );
          if (r.kind === "empty") return <div key={r.k} role="listitem" style={style} className="cal-ag-empty">{t("nothingPlanned")}</div>;
          if (r.kind === "ai") return (
            <button key={r.k} type="button" role="listitem" style={style} className="cal-ag-row" onClick={() => onOpenAutomation(r.o.automationId)}>
              <span className="cal-ag-time">{fmtTime(Date.parse(r.o.at), locale)}</span>
              <span className="badge badge-accent"><Icon name="sparkle" className="size-3" />{r.o.name}</span>
            </button>
          );
          const e = r.e;
          const sp = eventSpan(e);
          const allDay = inAllDayLane(e);
          const past = sp.end < now;
          // The time column carries the whole time (start, the end under it), so the line under the title is free for the
          // place. An event that ends on another day keeps its full range there.
          const oneDay = isSameDay(sp.start, sp.end);
          const sub = [allDay ? cals.get(e.calendarId)?.name : oneDay ? "" : fmtTimeRange(sp.start, sp.end, locale), e.location].filter(Boolean).join(" · ");
          return (
            <button key={r.k} type="button" role="listitem" style={{ ...style, ["--c" as string]: e.color ?? cals.get(e.calendarId)?.color ?? "#7b6cf2" }} className="cal-ag-row" data-past={past || undefined} data-declined={e.myResponse === "declined" || undefined} onClick={() => onOpen(e)}>
              <span className="cal-ag-time">
                <span>{allDay ? t("allDay") : fmtTime(sp.start, locale)}</span>
                {!allDay && oneDay && <span className="cal-ag-end"><span className="sr-only">– </span>{fmtTime(sp.end, locale)}</span>}
              </span>
              <span className="cal-ag-bar" aria-hidden />
              <span className="cal-ag-main">
                <span className="cal-ag-title">{e.title || t("untitled")}{e.syncState !== "synced" && <span className="cal-sync" data-state={e.syncState} aria-label={e.syncState === "error" ? t("syncError") : t("syncing")} />}</span>
                {sub && <span className="cal-ag-sub">{sub}</span>}
              </span>
              {e.conferenceUrl && <Icon name="camera" />}
            </button>
          );
        })}
      </div>
    </div>
  );
});
