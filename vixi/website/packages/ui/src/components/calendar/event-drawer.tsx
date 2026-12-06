"use client";
// The event drawer (side sheet on desktop, bottom sheet on phones): every field of an event, RSVP, Join, Ask Vixi, Delete.
// Saving sends only what changed; the page asks this / following / all for a recurring event before it writes.
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { CalendarDto, CalendarSettings, EventDto, EventInput, Rsvp } from "@hermes/protocol";
import { cx, Toggle } from "../ui";
import { Icon } from "../app/icons";
import { Seg } from "./calendar-parts";
import { Sheet } from "./sheet";
import { dayKey, fmtDateTime, fmtShortDay, fmtTimeRange, fromDayKey, MIN, addDays } from "./dates";
import { isRecurring } from "./layout";
import { providerCaps } from "./provider-caps";

type T = (k: string, v?: Record<string, string | number>) => string;
export interface DraftEvent { start: Date; end: Date; allDay?: boolean; title?: string; calendarId?: string; todoId?: string; /** Asked for with "More options": open with every field showing. */ more?: boolean }

const REPEATS = ["none", "daily", "weekdays", "weekly", "monthly", "yearly"] as const;
type Repeat = (typeof REPEATS)[number] | "custom";
const BYDAY = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
export function repeatOf(rr: string[] | null | undefined): Repeat {
  const r = (rr ?? []).find((x) => x.startsWith("RRULE:"))?.slice(6) ?? "";
  if (!r) return "none";
  if (/^FREQ=DAILY$/.test(r)) return "daily";
  if (/^FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR$/.test(r)) return "weekdays";
  if (/^FREQ=WEEKLY(;BYDAY=[A-Z]{2})?$/.test(r)) return "weekly";
  if (/^FREQ=MONTHLY$/.test(r)) return "monthly";
  if (/^FREQ=YEARLY$/.test(r)) return "yearly";
  return "custom";
}
export function rruleOf(rep: Repeat, start: Date, keep: string[] | null): string[] | null {
  switch (rep) {
    case "none": return null;
    case "daily": return ["RRULE:FREQ=DAILY"];
    case "weekdays": return ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"];
    case "weekly": return [`RRULE:FREQ=WEEKLY;BYDAY=${BYDAY[start.getDay()]}`];
    case "monthly": return ["RRULE:FREQ=MONTHLY"];
    case "yearly": return ["RRULE:FREQ=YEARLY"];
    case "custom": return keep;
  }
}
const hm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const at = (day: string, time: string) => { const d = fromDayKey(day); const [h, m] = time.split(":").map(Number); d.setHours(h ?? 0, m ?? 0, 0, 0); return d; };
const REMINDERS = [-1, 0, 5, 10, 30, 60, 1440];

interface Form {
  title: string; allDay: boolean; startDay: string; startTime: string; endDay: string; endTime: string; calendarId: string; repeat: Repeat;
  location: string; addVideo: boolean; notes: string; reminder: number; guests: string[]; guestDraft: string; notify: boolean;
}

function formOf(ev: EventDto | null, draft: DraftEvent | null, defCal: string, dflt: number): Form {
  if (ev) {
    const s = new Date(ev.start), e = new Date(ev.end);
    const allDay = ev.allDay;
    const endDay = allDay && ev.endDate ? dayKey(addDays(fromDayKey(ev.endDate), -1)) : dayKey(e);
    return {
      title: ev.title, allDay, startDay: allDay && ev.startDate ? ev.startDate : dayKey(s), startTime: hm(s), endDay, endTime: hm(e), calendarId: ev.calendarId,
      repeat: repeatOf(ev.recurrence), location: ev.location ?? "", addVideo: false, notes: ev.notes ?? "", reminder: ev.reminders?.[0] ?? -1,
      guests: ev.attendees.filter((a) => !a.self).map((a) => a.email), guestDraft: "", notify: true,
    };
  }
  const s = draft?.start ?? new Date(), e = draft?.end ?? new Date(+s + dflt * MIN);
  return {
    title: draft?.title ?? "", allDay: !!draft?.allDay, startDay: dayKey(s), startTime: hm(s), endDay: dayKey(draft?.allDay ? s : e), endTime: hm(e),
    calendarId: draft?.calendarId ?? defCal, repeat: "none", location: "", addVideo: false, notes: "", reminder: 10, guests: [], guestDraft: "", notify: true,
  };
}

/** The EventInput fields that differ between the form and `ev` (all of them for a new event). */
export function formToInput(f: Form, ev: EventDto | null, untitled = "Untitled"): Partial<EventInput> {
  const start = f.allDay ? fromDayKey(f.startDay) : at(f.startDay, f.startTime);
  let end = f.allDay ? addDays(fromDayKey(f.endDay < f.startDay ? f.startDay : f.endDay), 1) : at(f.endDay, f.endTime);
  if (!f.allDay && +end <= +start) end = new Date(+start + 30 * MIN);
  const full: Partial<EventInput> = {
    title: f.title.trim() || untitled, calendarId: f.calendarId,
    ...(f.allDay ? { allDay: true, startDate: dayKey(start), endDate: dayKey(end), start: start.toISOString(), end: end.toISOString() } : { allDay: false, start: start.toISOString(), end: end.toISOString() }),
    location: f.location.trim() || null, notes: f.notes.trim() || null,
    reminders: f.reminder < 0 ? [] : [f.reminder],
    recurrence: rruleOf(f.repeat, start, ev?.recurrence ?? null),
    attendees: f.guests.map((email) => ({ email })),
    ...(f.addVideo ? { addVideo: true } : {}),
    ...(f.guests.length ? { notifyGuests: f.notify } : {}),
  };
  if (!ev) return full;
  const out: Partial<EventInput> = {};
  if (full.title !== ev.title) out.title = full.title;
  if (full.calendarId !== ev.calendarId) out.calendarId = full.calendarId;
  if (f.allDay !== ev.allDay || (f.allDay ? full.startDate !== ev.startDate || full.endDate !== ev.endDate : full.start !== new Date(ev.start).toISOString() || full.end !== new Date(ev.end).toISOString())) {
    Object.assign(out, { allDay: full.allDay, start: full.start, end: full.end, ...(f.allDay ? { startDate: full.startDate, endDate: full.endDate } : {}) });
  }
  if ((full.location ?? null) !== (ev.location ?? null)) out.location = full.location;
  if ((full.notes ?? null) !== (ev.notes ?? null)) out.notes = full.notes;
  if ((ev.reminders?.[0] ?? -1) !== f.reminder) out.reminders = full.reminders;
  if (!ev.recurringEventId && JSON.stringify(full.recurrence ?? null) !== JSON.stringify(ev.recurrence ?? null)) out.recurrence = full.recurrence;
  const was = ev.attendees.filter((a) => !a.self).map((a) => a.email).sort().join(",");
  if (was !== [...f.guests].sort().join(",")) { out.attendees = full.attendees; out.notifyGuests = f.notify; }
  if (f.addVideo) out.addVideo = true;
  return out;
}

export function EventDrawer({ open, event, draft, calendars, settings, locale, t, onClose, onSave, onDelete, onRsvp, onAsk }: {
  open: boolean; event: EventDto | null; draft: DraftEvent | null; calendars: CalendarDto[]; settings: CalendarSettings; locale?: string; t: T;
  onClose: () => void; onSave: (input: Partial<EventInput>, ev: EventDto | null) => void; onDelete: (ev: EventDto) => void;
  onRsvp: (ev: EventDto, r: "accepted" | "declined" | "tentative") => void; onAsk: (ev: EventDto | null, title: string) => void;
}) {
  const writable = useMemo(() => calendars.filter((c) => c.access === "owner" || c.access === "writer"), [calendars]);
  const defCal = writable.find((c) => c.isDefault)?.id ?? writable[0]?.id ?? "";
  const [f, setF] = useState<Form>(() => formOf(event, draft, defCal, settings.defaultDurationMin));
  const key = event ? `${event.id}:${event.updatedAt}` : draft ? `new:${+draft.start}:${+draft.end}` : "none";
  const [lastKey, setLastKey] = useState(key);
  const sent = useRef(false);
  const [sentUi, setSentUi] = useState(false);
  const [more, setMore] = useState(!!draft?.more);
  if (key !== lastKey) { sent.current = false; setSentUi(false); setLastKey(key); setMore(!!draft?.more); setF(formOf(event, draft, defCal, settings.defaultDurationMin)); }
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const readOnly = !!event && !event.editable;
  const cal = calendars.find((c) => c.id === f.calendarId);
  const caps = providerCaps(cal?.provider);
  const ff: Form = caps.addVideo && caps.emailGuests ? f : { ...f, addVideo: false, notify: false };
  const changes = formToInput(ff, event, t("untitled"));
  const dirty = !event || Object.keys(changes).length > 0;
  const recurring = !!event && isRecurring(event);
  const me = event?.attendees.find((a) => a.self);
  const canRsvp = !!event && !!me && !me.organizer && event.attendees.length > 1;
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!open) return; const i = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(i); }, [open]);
  const joinSoon = !!event?.conferenceUrl && Date.parse(event.start) - now < 5 * 60_000 && Date.parse(event.end) > now;

  // One submit per open drawer: a double-click on Create must not write twice (or fall through to the grid).
  useEffect(() => { if (open) { sent.current = false; setSentUi(false); } }, [open]);
  const save = () => {
    if (sent.current) return;
    if (!readOnly && dirty) { sent.current = true; setSentUi(true); onSave(event ? changes : formToInput(ff, null, t("untitled")), event); } else onClose();
  };
  const addGuest = () => {
    const v = f.guestDraft.trim().replace(/[,;]$/, "");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return;
    setF((x) => ({ ...x, guests: x.guests.includes(v) ? x.guests : [...x.guests, v], guestDraft: "" }));
  };
  const statusIcon = (r?: Rsvp) => (r === "accepted" ? "check-circle" : r === "declined" ? "x-circle" : r === "tentative" ? "info" : "clock");

  // The event form past title and time. What the event already has stays in view; the empty rest waits behind "More options".
  const has: Record<string, boolean> = {
    repeat: !!event && isRecurring(event), video: !!event?.conferenceUrl, location: !!event?.location, guests: !!event && event.attendees.length > 0,
    reminder: !!event?.reminders?.length && event.reminders[0] !== 10, notes: !!event?.notes, // 10 minutes is what every new event gets
  };
  const fields: Record<string, React.ReactNode> = {
    repeat: !event?.recurringEventId && (
      <div className="cal-field">
        <Icon name="refresh" className="cal-field-icon" />
        <div className="cal-field-body">
          <select className="select" value={f.repeat} onChange={(e) => set("repeat", e.target.value as Repeat)} disabled={readOnly} aria-label={t("drawer.repeat")}>
            {REPEATS.map((r) => <option key={r} value={r}>{t(`repeat.${r}`, { day: fmtShortDay(fromDayKey(f.startDay), locale).split(",")[0] ?? "" })}</option>)}
            {f.repeat === "custom" && <option value="custom">{t("repeat.custom")}</option>}
          </select>
        </div>
      </div>
    ),
    calendar: <div className="cal-field">
      <span className="cal-field-icon"><span className="cal-dot" style={{ ["--c" as string]: event?.color ?? cal?.color ?? "#7b6cf2" }} /></span>
      <div className="cal-field-body">
        <select className="select" value={f.calendarId} onChange={(e) => set("calendarId", e.target.value)} disabled={readOnly} aria-label={t("drawer.calendar")}>
          {(readOnly ? calendars : writable).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
    </div>,
    video: (caps.addVideo || !!event?.conferenceUrl) && <div className="cal-field">
      <Icon name="camera" className="cal-field-icon" />
      <div className="cal-field-body">
        {event?.conferenceUrl ? (
          <div className="cal-switch">
            <span className="min-w-0 truncate text-muted">{hostOf(event.conferenceUrl)}</span>
            <a href={event.conferenceUrl} target="_blank" rel="noreferrer" className={cx("btn", joinSoon ? "btn-primary" : "btn-secondary")} data-testid="event-join">{t("drawer.join")}</a>
          </div>
        ) : (
          <div className="cal-switch"><span>{t("drawer.addVideo")}</span><Toggle checked={f.addVideo} onChange={(v) => set("addVideo", v)} label={t("drawer.addVideo")} disabled={readOnly} /></div>
        )}
      </div>
    </div>,
    location: <div className="cal-field">
      <Icon name="globe" className="cal-field-icon" />
      <div className="cal-field-body">
        <div className="flex items-center gap-2">
          <input className="input min-w-0 flex-1" value={f.location} onChange={(e) => set("location", e.target.value)} placeholder={t("drawer.location")} aria-label={t("drawer.location")} disabled={readOnly} />
          {f.location.trim() && <a className="icon-btn icon-btn-lg" href={`https://maps.google.com/?q=${encodeURIComponent(f.location.trim())}`} target="_blank" rel="noreferrer" aria-label={t("drawer.map")} title={t("drawer.map")}><Icon name="external" className="size-[18px]" /></a>}
        </div>
      </div>
    </div>,
    guests: <div className="cal-field">
      <Icon name="people" className="cal-field-icon" />
      <div className="cal-field-body">
        {canRsvp && (
          <div className="grid gap-1.5">
            <p className="label !mb-0">{t("drawer.going")}</p>
            <Seg<"accepted" | "tentative" | "declined">
              label={t("drawer.going")} value={me?.response === "accepted" || me?.response === "tentative" || me?.response === "declined" ? me.response : null}
              onChange={(v) => onRsvp(event!, v)}
              options={[{ value: "accepted", label: t("rsvp.yes") }, { value: "tentative", label: t("rsvp.maybe") }, { value: "declined", label: t("rsvp.no") }]}
            />
          </div>
        )}
        {event && event.attendees.length > 0 && (
          <ul className="cal-guests" aria-label={t("drawer.guests")}>
            {event.attendees.map((a) => (
              <li key={a.email} className="cal-guest">
                <span className="tile tile-sm" aria-hidden>{(a.name || a.email).slice(0, 1).toUpperCase()}</span>
                <span className="cal-guest-name">{a.name || a.email}{a.organizer && <span>{t("drawer.organizer")}</span>}{a.self && <span>{t("drawer.you")}</span>}</span>
                <span className="cal-rsvp" data-r={a.response ?? "needsAction"} title={t(`rsvp.${a.response ?? "needsAction"}`)}><Icon name={statusIcon(a.response)} /><span className="sr-only">{t(`rsvp.${a.response ?? "needsAction"}`)}</span></span>
              </li>
            ))}
          </ul>
        )}
        {!readOnly && (
          <>
            {!event && f.guests.length > 0 && (
              <ul className="cal-chips">
                {f.guests.map((g) => (
                  <li key={g} className="badge vx-pop">{g}<button type="button" className="hit" onClick={() => set("guests", f.guests.filter((x) => x !== g))} aria-label={t("drawer.removeGuest", { email: g })}><Icon name="x" className="size-3" /></button></li>
                ))}
              </ul>
            )}
            <input
              className="input" type="email" inputMode="email" value={f.guestDraft} placeholder={t("drawer.addGuests")} aria-label={t("drawer.addGuests")}
              onChange={(e) => set("guestDraft", e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addGuest(); } }} onBlur={addGuest}
            />
            {caps.emailGuests && f.guests.length > 0 && <div className="cal-switch"><span>{t("drawer.notifyGuests")}</span><Toggle checked={f.notify} onChange={(v) => set("notify", v)} label={t("drawer.notifyGuests")} /></div>}
          </>
        )}
      </div>
    </div>,
    reminder: <div className="cal-field">
      <Icon name="bell" className="cal-field-icon" />
      <div className="cal-field-body">
        <select className="select" value={f.reminder} onChange={(e) => set("reminder", Number(e.target.value))} disabled={readOnly} aria-label={t("drawer.reminder")}>
          {REMINDERS.map((m) => <option key={m} value={m}>{m < 0 ? t("reminder.none") : m === 0 ? t("reminder.atStart") : m < 60 ? t("reminder.min", { n: m }) : m < 1440 ? t("reminder.hour", { n: m / 60 }) : t("reminder.day")}</option>)}
        </select>
      </div>
    </div>,
    notes: <div className="cal-field">
      <Icon name="file-text" className="cal-field-icon" />
      <div className="cal-field-body">
        <textarea className="textarea" rows={3} value={f.notes} onChange={(e) => set("notes", e.target.value)} placeholder={t("drawer.notes")} aria-label={t("drawer.notes")} disabled={readOnly} />
      </div>
    </div>,
  };
  const order = Object.keys(fields).filter((k) => fields[k]);
  const first = order.filter((k) => has[k]);
  const rest = order.filter((k) => !has[k]);

  return (
    <Sheet
      open={open} onClose={onClose} label={event ? t("drawer.editLabel") : t("drawer.newLabel")} closeLabel={t("drawer.close")} testid="event-drawer"
      header={<>
        <span className="truncate">{event ? t("drawer.editLabel") : t("drawer.newLabel")}</span>
        {event?.syncState === "pending" && <span className="cal-sheet-sub">{t("syncing")}</span>}
        {event?.syncState === "error" && <span className="cal-sheet-sub !text-danger-text">{t("syncError")}</span>}
      </>}
      actions={<button type="button" className="icon-btn" onClick={() => onAsk(event, f.title)} aria-label={t("drawer.ask")} title={t("drawer.ask")}><Icon name="sparkle" className="size-[18px]" /></button>}
      footer={readOnly ? undefined : (
        <>
          {event && <button type="button" className="btn btn-danger-outline me-auto" onClick={() => onDelete(event)} data-testid="event-delete">{t("drawer.delete")}</button>}
          <button type="button" className="btn btn-primary" onClick={save} disabled={!dirty || sentUi} data-testid="event-save">{event ? t("drawer.save") : t("drawer.create")}</button>
        </>
      )}
    >
      <form className="cal-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div className="grid gap-2">
          <input
            className="input" value={f.title} onChange={(e) => set("title", e.target.value)} placeholder={t("drawer.titlePlaceholder")} aria-label={t("drawer.title")}
            disabled={readOnly} data-autofocus={!event || undefined} enterKeyHint="done"
          />
          {readOnly && <p className="cal-note"><Icon name="lock" />{t("drawer.readOnly")}</p>}
          {event?.recurringEventId && <p className="cal-note"><Icon name="refresh" />{t("drawer.partOfSeries")}</p>}
        </div>

        {/* When */}
        <div className="cal-field">
          <Icon name="clock" className="cal-field-icon" />
          <div className="cal-field-body">
            <div className="cal-when" data-one-day={!f.allDay && f.endDay === f.startDay ? "" : undefined}>
              <input type="date" className="input cal-in-date" value={f.startDay} onChange={(e) => { const v = e.target.value; setF((x) => ({ ...x, startDay: v, endDay: x.endDay < v || x.endDay === x.startDay ? v : x.endDay })); }} aria-label={t("drawer.startDate")} disabled={readOnly} />
              {!f.allDay && <input type="time" step={300} className="input cal-in-time" value={f.startTime} aria-label={t("drawer.startTime")} disabled={readOnly}
                onChange={(e) => { const v = e.target.value; setF((x) => { const dur = +at(x.endDay, x.endTime) - +at(x.startDay, x.startTime); const ne = new Date(+at(x.startDay, v) + Math.max(dur, 15 * MIN)); return { ...x, startTime: v, endDay: dayKey(ne), endTime: hm(ne) }; }); }} />}
              <span aria-hidden>–</span>
              {(f.allDay || f.endDay !== f.startDay) && <input type="date" className="input cal-in-date" value={f.endDay} min={f.startDay} onChange={(e) => set("endDay", e.target.value)} aria-label={t("drawer.endDate")} disabled={readOnly} />}
              {!f.allDay && <input type="time" step={300} className="input cal-in-time" value={f.endTime} onChange={(e) => set("endTime", e.target.value)} aria-label={t("drawer.endTime")} disabled={readOnly} />}
            </div>
            {!f.allDay && !readOnly && (
              <div className="cal-chips" role="group" aria-label={t("drawer.duration")}>
                {[15, 30, 45, 60, 90, 120].map((m) => {
                  const cur = (+at(f.endDay, f.endTime) - +at(f.startDay, f.startTime)) / MIN;
                  return (
                    <button key={m} type="button" className="chip chip-filter" aria-pressed={cur === m}
                      onClick={() => { const ne = new Date(+at(f.startDay, f.startTime) + m * MIN); setF((x) => ({ ...x, endDay: dayKey(ne), endTime: hm(ne) })); }}>
                      {m < 60 ? t("drawer.minutes", { n: m }) : t("drawer.hours", { n: m / 60 })}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="cal-switch"><span>{t("drawer.allDay")}</span><Toggle checked={f.allDay} onChange={(v) => set("allDay", v)} label={t("drawer.allDay")} disabled={readOnly} /></div>
          </div>
        </div>

        {first.length > 0 && <div className="cal-form-more">{first.map((k) => <Fragment key={k}>{fields[k]}</Fragment>)}</div>}
        {rest.length > 0 && <button type="button" className="btn btn-ghost btn-sm cal-more" aria-expanded={more} onClick={() => setMore((m) => !m)} data-testid="event-more">
          {t("moreOptions")}<Icon name="chevron-down" className="cal-more-chev size-4" />
        </button>}
        {more && rest.length > 0 && <div className="cal-form-more vx-fade">{rest.map((k) => <Fragment key={k}>{fields[k]}</Fragment>)}</div>}

        {event && (
          <p className="cal-meta-line">
            <span>{fmtTimeRange(Date.parse(event.start), Date.parse(event.end), locale)} · {fmtDateTime(Date.parse(event.start), locale).split(",")[0]}</span>
            {event.source === "agent" && <span><Icon name="sparkle" />{t("drawer.byVixi")}</span>}
            {event.htmlLink && <a href={event.htmlLink} target="_blank" rel="noreferrer" className="link">{event.provider === "microsoft" ? t("drawer.openOutlook") : t("drawer.openGoogle")}<Icon name="external" /></a>}
          </p>
        )}
        {recurring && !readOnly && <p className="sr-only">{t("drawer.recurringHint")}</p>}
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}

function hostOf(u: string): string { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } }
