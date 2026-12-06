"use client";
// Structured editor for every Trigger type in packages/protocol/src/time.ts. Controlled: `value` in, `onChange` out.
import { useId, type ReactNode } from "react";
import type { Trigger, TriggerType } from "@hermes/protocol";
import { useLocale, useT } from "../i18n/provider";
import { cx, Toggle } from "../ui";
import { Icon } from "../app/icons";
import { fmtWeekday } from "../calendar/dates";
import { buildCron, defaultTrigger, EVENT_TYPES, fromLocalInput, parseCron, TIME_TYPES, toLocalInput, type CronPreset } from "./model";

type Of<K extends TriggerType> = Extract<Trigger, { type: K }>;

/** After a save that could not go through: the cursor moves into the field that is wrong (it may be screens away). */
export function focusInvalid(form: HTMLElement | null) {
  requestAnimationFrame(() => {
    const el = form?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid] :is(input, select, textarea)');
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "center" });
  });
}

/** `error` (what is wrong with this field) takes the hint's place while it stands. */
export function Field({ label, hint, error, children, htmlFor, className }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; htmlFor?: string; className?: string }) {
  return (
    <div className={cx("auto-field", className)}>
      {htmlFor ? <label className="label" htmlFor={htmlFor}>{label}</label> : <p className="label">{label}</p>}
      {children}
      {error ? <p className="field-error" role="alert">{error}</p> : hint && <p className="field-help">{hint}</p>}
    </div>
  );
}

function Num({ id, value, onChange, min, max, step = 1, suffix, placeholder }: { id?: string; value: number | null | undefined; onChange: (v: number | undefined) => void; min?: number; max?: number; step?: number; suffix?: string; placeholder?: string }) {
  return (
    <span className="auto-num" data-suffix={suffix ? "" : undefined}>
      <input id={id} type="number" inputMode="numeric" className="input tabular-nums" value={value ?? ""} min={min} max={max} step={step} placeholder={placeholder}
        onChange={(e) => { const v = e.target.value; onChange(v === "" ? undefined : Number(v)); }} />
      {suffix && <span className="auto-num-suffix">{suffix}</span>}
    </span>
  );
}

function Text({ id, value, onChange, placeholder, type = "text" }: { id?: string; value: string | undefined; onChange: (v: string) => void; placeholder?: string; type?: string }) {
  return <input id={id} type={type} className="input" value={value ?? ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
}

type Opt<T> = { value: T; label: string; icon?: string };

/** The system segmented control (.seg) as a radiogroup: sliding thumb, arrow keys move the choice. */
export function Seg<T extends string>({ options, value, onChange, label, className }: { options: Array<Opt<T>>; value: T; onChange: (v: T) => void; label: string; className?: string }) {
  const i = Math.max(0, options.findIndex((o) => o.value === value));
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = options[(i + d + options.length) % options.length]!;
    onChange(next.value);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[options.indexOf(next)]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className={cx("seg", className)} style={{ ["--n" as string]: options.length, ["--i" as string]: i }} onKeyDown={onKey}>
      <span className="seg-thumb" aria-hidden />
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1} className="seg-opt" onClick={() => onChange(o.value)}>
          {o.icon && <Icon name={o.icon} />}{o.label}
        </button>
      ))}
    </div>
  );
}

/** One choice out of a few: a segmented control up to three options, a select beyond that. */
export function Choice<T extends string>({ id, options, value, onChange, label }: { id?: string; options: Array<Opt<T>>; value: T; onChange: (v: T) => void; label: string }) {
  if (options.length <= 3) return <Seg options={options} value={value} onChange={onChange} label={label} />;
  return (
    <select id={id} aria-label={id ? undefined : label} className="select" value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

/** Several at once: toggle chips (.chip-filter). `even` lays them out as equal columns (weekdays). */
export function Chips<T extends string | number>({ options, value, onChange, label, even }: { options: Array<{ value: T; label: string; title?: string }>; value: T[]; onChange: (v: T[]) => void; label: string; even?: boolean }) {
  return (
    <div role="group" aria-label={label} className="auto-chips" data-even={even ? "" : undefined} style={even ? { ["--n" as string]: options.length } : undefined}>
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <button key={String(o.value)} type="button" className="chip chip-filter" aria-pressed={on} aria-label={o.title} title={o.title}
            onClick={() => onChange(on ? value.filter((x) => x !== o.value) : [...value, o.value])}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

const hm = (h: number, m: number) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;

export function TriggerEditor({ value, onChange, saved }: { value: Trigger; onChange: (t: Trigger) => void; saved?: boolean }) {
  const t = useT("app.time.automations.trigger");
  const id = useId();
  const set = (patch: Partial<Trigger>) => onChange({ ...value, ...patch } as Trigger);
  const group = TIME_TYPES.includes(value.type) ? "time" : "event";
  const types = group === "time" ? TIME_TYPES : EVENT_TYPES;
  return (
    <div className="auto-fields">
      <Seg<"time" | "event"> label={t("type")} value={group} onChange={(g) => { if (g !== group) onChange(defaultTrigger(g === "time" ? "cron" : "calendar_relative", value)); }}
        options={[{ value: "time", label: t("groupTime"), icon: "clock" }, { value: "event", label: t("groupEvent"), icon: "bolt" }]} />
      <Field label={t("type")} htmlFor={`${id}-type`}>
        <select id={`${id}-type`} className="select" value={value.type} onChange={(e) => onChange(defaultTrigger(e.target.value as TriggerType, value))} data-testid="trigger-type">
          {types.map((k) => <option key={k} value={k}>{t(`types.${k}`)}</option>)}
        </select>
      </Field>
      <Body value={value} set={set} id={id} saved={saved} />
      <ActiveHours value={value} set={set} id={id} />
    </div>
  );
}

function Body({ value, set, id, saved }: { value: Trigger; set: (p: Partial<Trigger>) => void; id: string; saved?: boolean }) {
  const t = useT("app.time.automations.trigger");
  switch (value.type) {
    case "at":
      return (
        <Field label={t("at")} htmlFor={`${id}-at`}>
          <input id={`${id}-at`} type="datetime-local" className="input" value={toLocalInput(value.at)} onChange={(e) => { const v = fromLocalInput(e.target.value); if (v) set({ at: v }); }} />
        </Field>
      );
    case "every":
      return (
        <div className="auto-row2">
          <Field label={t("everyMinutes")} htmlFor={`${id}-every`}><Num id={`${id}-every`} value={value.minutes} min={1} onChange={(v) => set({ minutes: v ?? 60 })} suffix={t("min")} /></Field>
          <Field label={t("startAt")} htmlFor={`${id}-start`} hint={t("startAtHint")}>
            <input id={`${id}-start`} type="datetime-local" className="input" value={toLocalInput(value.startAt)} onChange={(e) => set({ startAt: fromLocalInput(e.target.value) ?? undefined })} />
          </Field>
        </div>
      );
    case "cron": return <CronEditor value={value} set={set} id={id} />;
    case "rrule":
      return (
        <div className="auto-row2">
          <Field label={t("rrule")} htmlFor={`${id}-rr`} hint={t("rruleHint")}><Text id={`${id}-rr`} value={value.rrule} onChange={(v) => set({ rrule: v })} placeholder="RRULE:FREQ=WEEKLY;BYDAY=MO" /></Field>
          <Field label={t("dtstart")} htmlFor={`${id}-dt`}>
            <input id={`${id}-dt`} type="datetime-local" className="input" value={toLocalInput(value.dtstart)} onChange={(e) => { const v = fromLocalInput(e.target.value); if (v) set({ dtstart: v }); }} />
          </Field>
        </div>
      );
    case "calendar_relative": {
      const before = value.offsetMin <= 0;
      const mins = Math.abs(value.offsetMin);
      return (
        <>
          <div className="auto-row3">
            <Field label={t("offset")} htmlFor={`${id}-off`}><Num id={`${id}-off`} value={mins} min={0} max={10080} onChange={(v) => set({ offsetMin: (before ? -1 : 1) * (v ?? 0) })} suffix={t("min")} /></Field>
            <Field label={t("when")}>
              <Choice<"before" | "after"> label={t("when")} value={before ? "before" : "after"} onChange={(v) => set({ offsetMin: (v === "before" ? -1 : 1) * mins })} options={[{ value: "before", label: t("before") }, { value: "after", label: t("after") }]} />
            </Field>
            <Field label={t("anchor")}>
              <Choice<"start" | "end"> label={t("anchor")} value={value.anchor ?? "start"} onChange={(v) => set({ anchor: v })} options={[{ value: "start", label: t("starts") }, { value: "end", label: t("ends") }]} />
            </Field>
          </div>
          <CalFilter value={value.filter ?? {}} onChange={(filter) => set({ filter })} id={id} />
        </>
      );
    }
    case "calendar_change":
      return (
        <>
          <Field label={t("onEvents")}>
            <Chips label={t("onEvents")} value={value.on} onChange={(on) => set({ on: on.length ? on : value.on })}
              options={(["created", "updated", "cancelled", "invited"] as const).map((k) => ({ value: k, label: t(`calOn.${k}`) }))} />
          </Field>
          <CalFilter value={value.filter ?? {}} onChange={(filter) => set({ filter })} id={id} />
        </>
      );
    case "email":
      return (
        <>
          <Field label={t("provider")}>
            <Choice<"google" | "microsoft"> label={t("provider")} value={value.provider ?? "google"} onChange={(v) => set({ provider: v })} options={[{ value: "google", label: "Gmail" }, { value: "microsoft", label: "Outlook" }]} />
          </Field>
          <div className="auto-row2">
            <Field label={t("from")} htmlFor={`${id}-from`}><Text id={`${id}-from`} value={value.from} onChange={(v) => set({ from: v || undefined })} placeholder="billing@acme.co" /></Field>
            <Field label={t("subjectContains")} htmlFor={`${id}-subj`}><Text id={`${id}-subj`} value={value.subjectContains} onChange={(v) => set({ subjectContains: v || undefined })} placeholder={t("subjectPlaceholder")} /></Field>
          </div>
          <Field label={t("query")} htmlFor={`${id}-q`} hint={t("queryHint")}><Text id={`${id}-q`} value={value.query} onChange={(v) => set({ query: v || undefined })} placeholder="label:invoices" /></Field>
          <SwitchRow label={t("hasAttachment")} checked={!!value.hasAttachment} onChange={(v) => set({ hasAttachment: v || undefined })} />
        </>
      );
    case "todo":
      return (
        <Field label={t("todoOn")} htmlFor={`${id}-todo`}>
          <Choice id={`${id}-todo`} label={t("todoOn")} value={value.on} onChange={(v) => set({ on: v })} options={(["due", "overdue", "completed", "added"] as const).map((k) => ({ value: k, label: t(`todo.${k}`) }))} />
        </Field>
      );
    case "web_change":
      return (
        <>
          <Field label={t("url")} htmlFor={`${id}-url`}><Text id={`${id}-url`} type="url" value={value.url} onChange={(v) => set({ url: v })} placeholder="https://" /></Field>
          <div className="auto-row2">
            <Field label={t("contains")} htmlFor={`${id}-has`}><Text id={`${id}-has`} value={value.contains} onChange={(v) => set({ contains: v || undefined })} placeholder={t("containsPlaceholder")} /></Field>
            <Field label={t("priceBelow")} htmlFor={`${id}-price`}><Num id={`${id}-price`} value={value.priceBelow} min={0} step={0.01} onChange={(v) => set({ priceBelow: v })} /></Field>
          </div>
          <div className="auto-row2">
            <Field label={t("selector")} htmlFor={`${id}-sel`} hint={t("selectorHint")}><Text id={`${id}-sel`} value={value.selector} onChange={(v) => set({ selector: v || undefined })} placeholder=".price" /></Field>
            <Field label={t("checkEvery")} htmlFor={`${id}-ev`}><Num id={`${id}-ev`} value={value.everyMin} min={5} max={10080} onChange={(v) => set({ everyMin: v ?? 60 })} suffix={t("min")} /></Field>
          </div>
        </>
      );
    case "webhook":
      // The address itself lives on the automation's page (it is shown once, right after create or "make new address").
      return saved ? null : <p className="auto-note">{t("webhookAfterSave")}</p>;
    case "connection_event":
      return (
        <div className="auto-row2">
          <Field label={t("connection")} htmlFor={`${id}-conn`}>
            <select id={`${id}-conn`} className="select" value={value.connection} onChange={(e) => set({ connection: e.target.value })}>
              {["github", "linear", "notion", "slack", "stripe", "shopify"].map((c) => <option key={c} value={c}>{c[0]!.toUpperCase() + c.slice(1)}</option>)}
            </select>
          </Field>
          <Field label={t("event")} htmlFor={`${id}-evn`} hint={t("eventHint")}><Text id={`${id}-evn`} value={value.event} onChange={(v) => set({ event: v })} placeholder="issue.opened" /></Field>
        </div>
      );
    case "location":
      return (
        <>
          <Field label={t("locationOn")}>
            <Choice<"arrive" | "leave"> label={t("locationOn")} value={value.on} onChange={(v) => set({ on: v })} options={[{ value: "arrive", label: t("arrive") }, { value: "leave", label: t("leave") }]} />
          </Field>
          <Field label={t("place")} htmlFor={`${id}-pl`}><Text id={`${id}-pl`} value={value.place.name} onChange={(v) => set({ place: { ...value.place, name: v } })} /></Field>
          <div className="auto-row3">
            <Field label={t("lat")} htmlFor={`${id}-lat`}><Num id={`${id}-lat`} value={value.place.lat} step={0.0001} onChange={(v) => set({ place: { ...value.place, lat: v ?? 0 } })} /></Field>
            <Field label={t("lng")} htmlFor={`${id}-lng`}><Num id={`${id}-lng`} value={value.place.lng} step={0.0001} onChange={(v) => set({ place: { ...value.place, lng: v ?? 0 } })} /></Field>
            <Field label={t("radius")} htmlFor={`${id}-rad`}><Num id={`${id}-rad`} value={value.place.radiusM} min={50} max={5000} onChange={(v) => set({ place: { ...value.place, radiusM: v ?? 150 } })} suffix="m" /></Field>
          </div>
          <p className="field-help">{t("locationHint")}</p>
        </>
      );
    case "device":
      return (
        <Field label={t("deviceOn")}>
          <Choice label={t("deviceOn")} value={value.on} onChange={(v) => set({ on: v })} options={(["online", "offline", "idle"] as const).map((k) => ({ value: k, label: t(`device.${k}`) }))} />
        </Field>
      );
    case "smart": {
      const src = value.source;
      return (
        <>
          <Field label={t("condition")} htmlFor={`${id}-cond`} hint={t("conditionHint")}>
            <textarea id={`${id}-cond`} className="textarea" rows={2} value={value.condition} placeholder={t("conditionPlaceholder")} onChange={(e) => set({ condition: e.target.value })} />
          </Field>
          <Field label={t("source")}>
            <Choice label={t("source")} value={src.kind} onChange={(k) => set({ source: { kind: k } })} options={(["search", "url", "connection"] as const).map((k) => ({ value: k, label: t(`sourceKind.${k}`) }))} />
          </Field>
          {src.kind === "url" && <Field label={t("url")} htmlFor={`${id}-surl`}><Text id={`${id}-surl`} type="url" value={src.url} onChange={(v) => set({ source: { ...src, url: v } })} placeholder="https://" /></Field>}
          {src.kind === "search" && <Field label={t("searchQuery")} htmlFor={`${id}-sq`}><Text id={`${id}-sq`} value={src.query} onChange={(v) => set({ source: { ...src, query: v } })} /></Field>}
          {src.kind === "connection" && (
            <div className="auto-row2">
              <Field label={t("connection")} htmlFor={`${id}-sc`}><Text id={`${id}-sc`} value={src.connection} onChange={(v) => set({ source: { ...src, connection: v } })} placeholder="github" /></Field>
              <Field label={t("path")} htmlFor={`${id}-sp`}><Text id={`${id}-sp`} value={src.path} onChange={(v) => set({ source: { ...src, path: v } })} placeholder="/repos/me/app/issues" /></Field>
            </div>
          )}
          <Field label={t("checkEvery")} htmlFor={`${id}-sev`}><Num id={`${id}-sev`} value={value.everyMin} min={5} max={10080} onChange={(v) => set({ everyMin: v ?? 60 })} suffix={t("min")} /></Field>
        </>
      );
    }
  }
}

function CronEditor({ value, set, id }: { value: Of<"cron">; set: (p: Partial<Trigger>) => void; id: string }) {
  const t = useT("app.time.automations.trigger");
  const locale = useLocale();
  const parts = parseCron(value.cron);
  const upd = (p: Partial<typeof parts>) => set({ cron: buildCron({ ...parts, ...p }, value.cron) });
  const presets: CronPreset[] = ["daily", "weekdays", "weekly", "monthly", "hourly", "custom"];
  // Weekday names starting Monday (index = cron day number).
  const days = [1, 2, 3, 4, 5, 6, 0].map((d) => ({ value: d, label: fmtWeekday(new Date(2026, 10, 1 + d), locale, "short"), title: fmtWeekday(new Date(2026, 10, 1 + d), locale, "long") }));
  return (
    <>
      <div className="auto-row2">
        <Field label={t("repeat")} htmlFor={`${id}-rep`}>
          <Choice<CronPreset> id={`${id}-rep`} label={t("repeat")} value={parts.preset} options={presets.map((p) => ({ value: p, label: t(`presets.${p}`) }))}
            onChange={(p) => set({ cron: p === "custom" ? value.cron : buildCron({ ...parts, preset: p }, value.cron) })} />
        </Field>
        {parts.preset === "hourly" && <Field label={t("minuteOfHour")} htmlFor={`${id}-moh`}><Num id={`${id}-moh`} value={parts.minute} min={0} max={59} onChange={(v) => upd({ minute: v ?? 0 })} /></Field>}
        {parts.preset !== "hourly" && parts.preset !== "custom" && (
          <Field label={t("time")} htmlFor={`${id}-time`}>
            <input id={`${id}-time`} type="time" className="input" value={hm(parts.hour, parts.minute)} onChange={(e) => { const [h, m] = e.target.value.split(":").map(Number); if (Number.isFinite(h) && Number.isFinite(m)) upd({ hour: h!, minute: m! }); }} />
          </Field>
        )}
        {parts.preset === "custom" && <Field label={t("cron")} htmlFor={`${id}-cron`} hint={t("cronHint")}><Text id={`${id}-cron`} value={value.cron} onChange={(v) => set({ cron: v })} placeholder="0 9 * * 1-5" /></Field>}
      </div>
      {parts.preset === "weekly" && (
        <Field label={t("onDays")}><Chips even label={t("onDays")} value={parts.dow} onChange={(dow) => upd({ dow: dow.length ? dow : parts.dow })} options={days} /></Field>
      )}
      <div className="auto-row2">
        {parts.preset === "monthly" && <Field label={t("dayOfMonth")} htmlFor={`${id}-dom`}><Num id={`${id}-dom`} value={parts.dom} min={1} max={31} onChange={(v) => upd({ dom: v ?? 1 })} /></Field>}
        <Field label={t("tz")} htmlFor={`${id}-tz`}><Text id={`${id}-tz`} value={value.tz} onChange={(v) => set({ tz: v || undefined })} placeholder="America/Toronto" /></Field>
      </div>
    </>
  );
}

function CalFilter({ value, onChange, id }: { value: NonNullable<Of<"calendar_relative">["filter"]>; onChange: (f: NonNullable<Of<"calendar_relative">["filter"]>) => void; id: string }) {
  const t = useT("app.time.automations.trigger");
  return (
    <div className="auto-sub">
      <p className="auto-sub-title">{t("filter")}</p>
      <Field label={t("titleContains")} htmlFor={`${id}-tc`}><Text id={`${id}-tc`} value={value.titleContains} onChange={(v) => onChange({ ...value, titleContains: v || undefined })} placeholder={t("titlePlaceholder")} /></Field>
      <SwitchRow label={t("externalAttendees")} checked={!!value.externalAttendees} onChange={(v) => onChange({ ...value, externalAttendees: v || undefined })} />
      <SwitchRow label={t("hasVideo")} checked={!!value.hasVideo} onChange={(v) => onChange({ ...value, hasVideo: v || undefined })} />
      <Field label={t("minAttendees")} htmlFor={`${id}-ma`}><Num id={`${id}-ma`} value={value.minAttendees} min={0} max={500} onChange={(v) => onChange({ ...value, minAttendees: v })} /></Field>
    </div>
  );
}

function ActiveHours({ value, set, id }: { value: Trigger; set: (p: Partial<Trigger>) => void; id: string }) {
  const t = useT("app.time.automations.trigger");
  const ah = value.activeHours;
  if (value.type === "at") return null;
  return (
    <div className="auto-sub">
      <SwitchRow label={t("activeHours")} hint={t("activeHoursHint")} checked={!!ah} onChange={(v) => set({ activeHours: v ? { start: "09:00", end: "18:00" } : undefined })} />
      {ah && (
        <div className="auto-row2">
          <Field label={t("from")} htmlFor={`${id}-ahs`}><input id={`${id}-ahs`} type="time" className="input" value={ah.start} onChange={(e) => e.target.value && set({ activeHours: { ...ah, start: e.target.value } })} /></Field>
          <Field label={t("until")} htmlFor={`${id}-ahe`}><input id={`${id}-ahe`} type="time" className="input" value={ah.end} onChange={(e) => e.target.value && set({ activeHours: { ...ah, end: e.target.value } })} /></Field>
        </div>
      )}
    </div>
  );
}

export function SwitchRow({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="auto-switch">
      <div className="min-w-0 flex-1"><p className="group-title">{label}</p>{hint && <p className="group-detail">{hint}</p>}</div>
      <Toggle label={label} checked={checked} onChange={onChange} disabled={disabled} />
    </div>
  );
}
