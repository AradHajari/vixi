/**
 * Round 6 kit: building blocks for the combined-workflow films (slack, email, devices, teams, education).
 * A Workbench shows the app Vixi is using right now (tabs for every app it has touched); the views are small,
 * pure functions of `t` (day compare, forecast, places, table, mail board). All text comes in as props.
 */
import type { ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { AppTile, Ico, type AppKey } from "../icons";
import { ActButton, Chip, Person, cx } from "../kit";
import { Swap } from "../swap";
import { typed } from "../timeline";

const on = (t: number, at?: number, until?: number) => (at === undefined || t >= at) && (until === undefined || t < until);

/* ---------- workbench: one tab per app Vixi touches ---------- */

export type WbView = { at: number; key: string; app?: AppKey; icon?: string; label: string; node: (t: number) => ReactNode };

export function Workbench({ t, views }: { t: number; views: WbView[] }) {
  const shown = views.filter((v) => t >= v.at);
  const cur = shown[shown.length - 1] ?? views[0];
  const tabs: WbView[] = [];
  for (const v of views) if (t >= v.at && !tabs.some((x) => x.key === v.key)) tabs.push(v);
  return (
    <div className="dm-surface flex h-full min-h-0 flex-col bg-(--d-paper)">
      <div className="flex h-10 shrink-0 items-center gap-1 overflow-hidden border-b border-(--d-line) px-2" data-workbench>
        {tabs.map((v) => {
          const active = v.key === cur.key;
          return (
            <span key={v.key} className={cx("inline-flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1 text-[12px] font-medium leading-none dm-t", active ? "bg-(--d-mist) text-(--d-ink)" : "text-(--d-muted)")}>
              {v.app ? <AppTile app={v.app} size={18} /> : <span className="inline-flex size-[18px] items-center justify-center rounded-[5px] bg-[color-mix(in_oklab,currentColor_8%,transparent)]"><Ico name={v.icon ?? "dots"} size={11} /></span>}
              <span className={cx("truncate", !active && "hidden @3xl:inline")}>{v.label}</span>
            </span>
          );
        })}
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <Swap k={cur.key} className="h-full">{cur.node(t)}</Swap>
      </div>
    </div>
  );
}

/** A small framed block inside a view: title row + body. */
export function Panel({ title, sub, right, children, className }: { title: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cx("flex h-full min-h-0 flex-col px-3 pb-3 pt-2.5 @3xl:px-4", className)}>
      <p className="mb-2 flex shrink-0 items-center gap-2 text-[12.5px] font-semibold">
        <span className="min-w-0 truncate">{title}{sub && <span className="font-normal text-(--d-muted)"> · {sub}</span>}</span>
        {right && <span className="ms-auto shrink-0 font-normal">{right}</span>}
      </p>
      <div className="relative min-h-0 flex-1">{children}</div>
    </div>
  );
}

/** "Remembered …" card for the chat thread: the memory trace. */
export function MemNote({ label, text, source }: { label: string; text: string; source?: string }) {
  return (
    <div className="flex items-start gap-2 rounded-[14px] bg-(--d-iris-soft) px-3 py-2 text-[12.5px] leading-[18px] text-(--d-iris-text)" data-memory>
      <Ico name="brain" size={14} className="mt-[2px] shrink-0" />
      <p className="min-w-0"><b>{label}</b> {text}{source && <span> · {source}</span>}</p>
    </div>
  );
}

/* ---------- day compare: two calendars side by side ---------- */

export type Busy = { s: number; e: number; label: string };
export function DayCompare({ t, title, sub, start, end, cols, free, booked }: {
  t: number; title: string; sub?: string; start: number; end: number;
  cols: Array<{ who: string; hue: string; busy: Busy[] }>;
  free?: { at: number; s: number; e: number; label: string };
  booked?: { at: number; s: number; e: number; label: string };
}) {
  const top = (h: number) => `${((h - start) / (end - start)) * 100}%`;
  const hh = (h: number) => `${((Math.floor(h) + 11) % 12) + 1}`;
  const hours = Array.from({ length: end - start }, (_, i) => start + i);
  return (
    <Panel title={title} sub={sub}>
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 gap-2 ps-7 pb-1.5">
          {cols.map((c) => <p key={c.who} className="flex flex-1 items-center justify-center gap-1.5 text-[12px] font-medium"><Person name={c.who} hue={c.hue} size={18} />{c.who}</p>)}
        </div>
        <div className="relative min-h-0 flex-1">
          {hours.map((h, i) => (
            <div key={h} className="absolute inset-x-0 border-t border-(--d-line)" style={{ top: top(h) }}>
              <span className="absolute -top-[7px] start-0 bg-(--d-paper) pe-1 text-[10px] tabular-nums text-(--d-muted)">{i === 0 ? "" : hh(h)}</span>
            </div>
          ))}
          <div className="absolute inset-y-0 end-0 start-7 flex gap-2">
            {cols.map((c) => (
              <div key={c.who} className="relative flex-1">
                {c.busy.map((b) => (
                  <div key={b.label} className="absolute inset-x-0 overflow-hidden rounded-md border border-(--d-line) bg-(--d-mist) px-1.5 py-0.5 text-[10.5px] text-(--d-muted)" style={{ top: top(b.s), height: `calc(${top(b.e)} - ${top(b.s)} - 2px)` }}>
                    <span className="block truncate">{b.label}</span>
                  </div>
                ))}
                {booked && t >= booked.at && (
                  <div className="dm-land dm-sel absolute inset-x-0 z-10 overflow-hidden rounded-lg bg-(--d-cloud) px-1.5 py-1 text-[11px] font-semibold text-(--d-ink) shadow-[var(--d-raise)]" style={{ top: top(booked.s), height: `calc(${top(booked.e)} - ${top(booked.s)} - 2px)` }}>
                    <span className="flex items-center gap-1 truncate"><Ico name="check" size={11} stroke={2.6} className="shrink-0 text-(--d-success-text)" />{booked.label}</span>
                  </div>
                )}
              </div>
            ))}
            {free && t >= free.at && !(booked && t >= booked.at) && (
              <div className="dm-land pointer-events-none absolute inset-x-0 z-[5] flex items-center justify-center rounded-lg border border-dashed border-(--d-iris) bg-(--d-iris-soft)" style={{ top: top(free.s), height: `calc(${top(free.e)} - ${top(free.s)} - 2px)` }}>
                <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-(--d-iris-text)"><Ico name="check" size={12} stroke={2.6} />{free.label}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </Panel>
  );
}

/* ---------- forecast ---------- */

export function Wx({ kind, size = 22 }: { kind: "sun" | "rain" | "cloud"; size?: number }) {
  if (kind === "sun") return <Ico name="sun" size={size} />;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M7 15.5a4 4 0 1 1 .8-7.9A5 5 0 0 1 17.5 9a3.3 3.3 0 0 1-.5 6.5z" />
      {kind === "rain" && <path d="M9 18.5l-.8 2M13 18.5l-.8 2M17 18.5l-.8 2" />}
    </svg>
  );
}

export type Day = { d: string; kind: "sun" | "rain" | "cloud"; temp: string; note: string };
export function Forecast({ t, title, sub, days, litAt, pick, pickAt, verdict, hours }: { t: number; title: string; sub?: string; days: Day[]; litAt: number; pick: number; pickAt: number; verdict: string; hours?: { label: string; bars: number[]; marks: string[] } }) {
  return (
    <Panel title={title} sub={sub}>
      <div className="flex h-full min-h-0 flex-col">
      <div className="grid shrink-0 grid-cols-3 gap-2 @3xl:gap-3">
        {days.map((d, i) => {
          const hit = t >= litAt && d.kind === "rain";
          const chosen = t >= pickAt && i === pick;
          return (
            <div key={d.d} className={cx("flex flex-col items-center gap-1 rounded-[14px] border px-2 py-3 text-center dm-t @3xl:py-5", chosen ? "dm-sel border-transparent bg-(--d-cloud)" : hit ? "border-transparent bg-(--d-iris-soft)" : "border-(--d-line)")}>
              <p className="text-[12px] font-semibold">{d.d}</p>
              <span className={cx("dm-t", hit ? "text-(--d-iris-text)" : "text-(--d-muted)")}><Wx kind={d.kind} size={26} /></span>
              <p className="text-[13px] font-semibold tabular-nums">{d.temp}</p>
              <p className="text-[11px] leading-[14px] text-(--d-muted)">{d.note}</p>
            </div>
          );
        })}
      </div>
      {hours && (
        <div className="mt-3 hidden min-h-0 flex-1 flex-col rounded-[14px] border border-(--d-line) px-3 py-2.5 @3xl:flex">
          <p className="text-[11px] font-medium text-(--d-muted)">{hours.label}</p>
          <div className="mt-2 flex min-h-12 flex-1 items-end gap-1.5">
            {hours.bars.map((b, i) => <span key={i} className={cx("flex-1 rounded-t-[4px] dm-t-slow", t >= litAt ? "bg-(--d-iris)" : "bg-(--d-line)")} style={{ height: `${t >= litAt ? Math.max(8, b) : 8}%`, opacity: t >= litAt ? 0.35 + b / 160 : 1 }} />)}
          </div>
          <div className="mt-1 flex gap-1.5 text-[10px] tabular-nums text-(--d-muted)">{hours.marks.map((m, i) => <span key={i} className="flex-1 text-center">{m}</span>)}</div>
        </div>
      )}
      <p className={cx("mt-3 flex shrink-0 items-center gap-2 rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] font-medium dm-t", t >= pickAt ? "opacity-100" : "opacity-0")}><Ico name="check" size={13} stroke={2.4} className="text-(--d-success-text)" />{verdict}</p>
      </div>
    </Panel>
  );
}

/* ---------- places / generic cards list ---------- */

export type Place = { key: string; icon?: string; title: string; sub: string; right?: ReactNode; at: number; dimAt?: number; pickAt?: number; pin?: [number, number] };
/** A calm stylised map: faint streets, a "you" dot and one pin per place that has `pin` (x, y in %). */
export function MapBlock({ t, places }: { t: number; places: Place[] }) {
  return (
    <div className="relative mt-2.5 min-h-0 flex-1 overflow-hidden rounded-[14px] border border-(--d-line) bg-(--d-mist)" aria-hidden inert data-map>
      <svg className="absolute inset-0 size-full text-(--d-line)" preserveAspectRatio="none" viewBox="0 0 100 60">
        {[[0, 14, 100, 20], [0, 42, 100, 38], [18, 0, 30, 60], [64, 0, 58, 60], [82, 0, 90, 60]].map(([a, b, c, d], i) => <path key={i} d={`M${a} ${b} L${c} ${d}`} stroke="currentColor" strokeWidth="2.2" fill="none" vectorEffect="non-scaling-stroke" />)}
        <path d="M0 52 C 25 44, 40 56, 100 46" stroke="color-mix(in oklab, var(--d-sky) 40%, transparent)" strokeWidth="5" fill="none" vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="absolute size-2.5 rounded-full bg-(--d-iris) shadow-[0_0_0_5px_color-mix(in_oklab,var(--d-iris)_22%,transparent)]" style={{ left: "46%", top: "58%" }} />
      {places.filter((p) => p.pin).map((p) => {
        const shown = t >= p.at;
        const picked = p.pickAt !== undefined && t >= p.pickAt;
        const dim = p.dimAt !== undefined && t >= p.dimAt;
        return (
          <span key={p.key} className={cx("absolute -translate-x-1/2 -translate-y-full dm-t", shown ? "opacity-100" : "-translate-y-[140%] opacity-0", dim && "opacity-35")} style={{ left: `${p.pin![0]}%`, top: `${p.pin![1]}%` }}>
            <span className={cx("flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-[3px] text-[10.5px] font-semibold shadow-[var(--d-raise)] dm-t", picked ? "bg-(--d-ink) text-(--d-on-ink)" : "bg-(--d-paper) text-(--d-ink)")}><Ico name="pin" size={10} stroke={2.2} />{p.title}</span>
          </span>
        );
      })}
    </div>
  );
}

export function PlaceList({ t, title, sub, places, foot }: { t: number; title: string; sub?: string; places: Place[]; foot?: { at: number; node: ReactNode } }) {
  const showMap = places.some((p) => p.pin);
  return (
    <Panel title={title} sub={sub}>
      <div className="flex h-full min-h-0 flex-col">
      <ul className="flex shrink-0 flex-col gap-1 @3xl:gap-2">
        {places.map((p) => {
          const shown = t >= p.at;
          const picked = p.pickAt !== undefined && t >= p.pickAt;
          const dim = p.dimAt !== undefined && t >= p.dimAt;
          return (
            <li key={p.key} className={cx("flex items-center gap-3 rounded-[14px] border px-3 py-1.5 dm-t @3xl:py-2.5", shown ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0", picked ? "dm-sel border-transparent bg-(--d-cloud)" : "border-(--d-line)", dim && "opacity-45")}>
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-(--d-mist) text-(--d-muted)"><Ico name={p.icon ?? "pin"} size={15} /></span>
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate text-[13px] font-semibold">{p.title}</p>
                <p className="mt-0.5 truncate text-[11.5px] text-(--d-muted)">{p.sub}</p>
              </div>
              {p.right}
            </li>
          );
        })}
      </ul>
      {showMap && <MapBlock t={t} places={places} />}
      {foot && t >= foot.at && <div className="dm-land mt-2.5 shrink-0">{foot.node}</div>}
      </div>
    </Panel>
  );
}

/** A banner for a finished real-world action (booked, paid, sent). */
export function Banner({ icon, title, sub, tone = "success" }: { icon?: ReactNode; title: ReactNode; sub?: ReactNode; tone?: "success" | "iris" }) {
  return (
    <div className={cx("flex items-center gap-3 rounded-[14px] px-3 py-2.5", tone === "success" ? "bg-(--d-success-soft)" : "bg-(--d-iris-soft)")}>
      {icon ?? <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-(--d-success) text-white"><Ico name="check" size={14} stroke={2.6} /></span>}
      <div className="min-w-0 flex-1 leading-tight"><p className="truncate text-[13px] font-semibold">{title}</p>{sub && <p className="truncate text-[11.5px] text-(--d-muted)">{sub}</p>}</div>
    </div>
  );
}

/* ---------- table ---------- */

export type TRow = { key: string; cells: ReactNode[]; at: number; dimAt?: number; litAt?: [number, number]; tag?: (t: number) => ReactNode };
export function DataTable({ t, title, sub, right, cols, tpl, rows, foot }: {
  t: number; title: ReactNode; sub?: ReactNode; right?: ReactNode; cols: string[]; tpl: string; rows: TRow[]; foot?: { at: number; node: ReactNode };
}) {
  return (
    <Panel title={title} sub={sub} right={right}>
      <div className="flex h-full min-h-0 flex-col">
        <div className="grid shrink-0 gap-2 border-b border-(--d-line) px-2 pb-1.5 text-[10.5px] font-medium uppercase tracking-[0.04em] text-(--d-muted)" style={{ gridTemplateColumns: tpl }}>
          {cols.map((c, i) => <span key={i} className="truncate">{c}</span>)}
        </div>
        <ul className="min-h-0 flex-1 overflow-hidden">
          {rows.map((r) => {
            const lit = r.litAt && t >= r.litAt[0] && t < r.litAt[1];
            return (
              <li key={r.key} className={cx("grid items-center gap-2 border-b border-(--d-line) px-2 py-[7px] text-[12px] dm-t @3xl:py-2", t >= r.at ? "opacity-100" : "opacity-0", lit && "bg-(--d-iris-soft)", r.dimAt !== undefined && t >= r.dimAt && "opacity-40")} style={{ gridTemplateColumns: tpl }}>
                {r.cells.map((c, i) => <span key={i} className={cx("min-w-0 truncate", i === 0 && "font-medium")}>{c}</span>)}
              </li>
            );
          })}
        </ul>
        {foot && t >= foot.at && <div className="dm-land mt-2 shrink-0">{foot.node}</div>}
      </div>
    </Panel>
  );
}

/** A status chip whose label and tone change at given times: [at, label, tone][] (first applies from -inf). */
export function Status({ t, steps }: { t: number; steps: Array<[number, string, "plain" | "iris" | "success" | "warn" | "danger"]> }) {
  const cur = [...steps].reverse().find(([at]) => t >= at) ?? steps[0];
  return <Chip tone={cur[2]} className="dm-t">{cur[1]}</Chip>;
}

/* ---------- mail board: inbox + compose windows ---------- */

export type BoardRow = { key: string; from: string; subj: string; time: string; hue: string; at?: number; until?: number; unread?: boolean; tag?: { at: number; label: string; tone: "iris" | "success" | "warn" | "plain" }; star?: boolean; litAt?: [number, number]; doneAt?: number; attach?: boolean };
export type Compose = { at: number; until?: number; typeAt: number; to: string; subject: string; text: string; attach?: string; sentAt: number; cps?: number; action: string; sentLabel: string };

export function MailBoard({ t, label, count, chips, rows, composes }: {
  t: number; label: string; count?: ReactNode; chips?: Array<{ label: string; at: number; tone: "iris" | "plain" | "warn" | "success" }>; rows: BoardRow[]; composes?: Compose[];
}) {
  const ui = useT("demos.r6.ui");
  const cmp = composes?.find((c) => on(t, c.at, c.until));
  return (
    <div className="dm-surface relative flex h-full min-h-0 flex-col bg-(--d-paper)">
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
        <AppTile app="gmail" size={22} />
        <p className="min-w-0 flex-1 truncate text-[13px] font-semibold">{label}{count && <span className="font-normal tabular-nums text-(--d-muted)"> · {count}</span>}</p>
      </div>
      {chips && (
        <div className="flex shrink-0 flex-wrap gap-1.5 px-3 pt-2">
          {chips.filter((c) => t >= c.at).map((c) => <Chip key={c.label} tone={c.tone} className="dm-pop">{c.label}</Chip>)}
        </div>
      )}
      <ul className="dm-stagger min-h-0 flex-1 overflow-hidden pt-1">
        {rows.map((r) => {
          const shown = on(t, r.at, r.until);
          const lit = r.litAt && t >= r.litAt[0] && t < r.litAt[1];
          const done = r.doneAt !== undefined && t >= r.doneAt;
          return (
            <li key={r.key} className={cx("grid grid-cols-[minmax(0,1fr)] dm-t", shown ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
              <div className="min-h-0 overflow-hidden">
                <div className={cx("mx-1.5 flex items-center gap-3 rounded-xl border-b border-(--d-line) px-2.5 py-2 dm-t", lit && "dm-sel border-transparent bg-(--d-cloud)", done && "opacity-55")}>
                  <Person name={r.from} hue={r.hue} size={28} />
                  <div className="min-w-0 flex-1 leading-tight">
                    <p className="flex items-center gap-2 text-[12.5px]">
                      <span className={cx("truncate", r.unread && "font-semibold")}>{r.from}</span>
                      {r.star && <Ico name="bookmark" size={11} className="shrink-0 text-(--d-iris)" />}
                      <span className="ms-auto shrink-0 text-[11px] text-(--d-muted)">{r.time}</span>
                    </p>
                    <p className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-(--d-muted)">
                      {r.attach && <Ico name="link" size={11} className="shrink-0" />}
                      <span className="truncate">{r.subj}</span>
                      {r.tag && t >= r.tag.at && <Chip tone={r.tag.tone} className="dm-pop ms-auto !py-0 text-[10.5px]">{r.tag.label}</Chip>}
                    </p>
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {composes?.map((c) => {
        if (!(t >= c.at)) return null;
        const sent = t >= c.sentAt;
        const gone = c.until !== undefined && t >= c.until;
        if (gone) return null;
        const body = typed(c.text, t, c.typeAt, c.cps ?? 60);
        return (
          <div key={c.subject + c.to} className={cx("absolute inset-x-2.5 bottom-2.5 z-10 dm-t", cmp !== c && "hidden")}>
            <div className="dm-sheet overflow-hidden rounded-[14px] border border-(--d-line) bg-(--d-cloud) shadow-[var(--d-raise)]">
              <div className="flex items-center gap-1.5 border-b border-(--d-line) px-3 py-1.5 text-[11px] font-medium text-(--d-muted)"><Ico name="pen" size={11} />{ui("newMessage")}</div>
              <div className="px-3 pt-1.5 text-[11.5px] leading-[17px]">
                <p className="flex gap-2 border-b border-(--d-line) pb-1"><span className="w-12 shrink-0 text-(--d-muted)">{ui("to")}</span><span className="truncate font-medium">{c.to}</span></p>
                <p className="flex gap-2 border-b border-(--d-line) py-1"><span className="w-12 shrink-0 text-(--d-muted)">{ui("subject")}</span><span className="truncate font-medium">{c.subject}</span></p>
                <p className="min-h-[58px] whitespace-pre-line py-1.5 text-[12px] leading-[18px] @3xl:min-h-[70px] @3xl:text-[12.5px]">
                  {body}{body.length < c.text.length && <span className="dm-caret text-(--d-iris)" />}
                </p>
              </div>
              <div className="flex items-center gap-2 border-t border-(--d-line) px-3 py-1.5">
                {c.attach && <Chip><Ico name="file" size={11} />{c.attach}</Chip>}
                {sent
                  ? <p className="dm-fade ms-auto flex items-center gap-1.5 text-[12px] font-medium text-(--d-success-text)"><Ico name="check" size={13} stroke={2.6} />{c.sentLabel}</p>
                  : <ActButton t={t} at={c.sentAt} className="ms-auto h-7 px-3 text-[12.5px]">{c.action}</ActButton>}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
