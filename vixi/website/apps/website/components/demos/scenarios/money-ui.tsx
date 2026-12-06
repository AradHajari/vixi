/**
 * Round 6: the surfaces of the money films (payments.a/b/c, shopping.a/b/c). Real-looking app panels (chat thread,
 * week, flights, subscriptions, receipt, cart, Shopify dashboard, email preview…) that a MoneyStage swaps through as
 * the film moves on, plus the phone approval sheet (limit bar, Face ID, receipt). Pure functions of `t`, fluid width.
 */
import type { ReactNode } from "react";
import { Ico, type AppKey } from "../icons";
import { ActButton, AppWindow, Chip, Person, cx } from "../kit";
import { useFitAnchor } from "../hooks";
import { PhoneFrame } from "../phone";
import { Swap } from "../swap";
import { ease, prog } from "../timeline";
import { Check, Landed, Rows, type ListRow } from "./surfaces";
import { AppTile } from "../icons";

const on = (t: number, at?: number) => at === undefined || t >= at;
const Body = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cx("flex h-full min-h-0 flex-col gap-2 overflow-hidden p-2.5 @3xl:gap-2.5 @3xl:p-4", className)}>{children}</div>
);

/* ---------- the stage: panels that swap, plus the phone ---------- */

export type Panel = { key: string; at: number; app: AppKey; title: string; sub?: string; node: (t: number) => ReactNode };
export type PhoneSpec = { at: number; /** Narrow panes hide the sheet after this (the film moves on). */ until: number; node: (t: number, compact: boolean) => ReactNode; behind: ReactNode };

export function MoneyStage({ t, panels, phone }: { t: number; panels: Panel[]; phone?: PhoneSpec }) {
  const cur = [...panels].reverse().find((p) => t >= p.at) ?? panels[0];
  const win = <AppWindow app={cur.app} title={cur.title} sub={cur.sub}><Swap k={cur.key} className="h-full">{cur.node(t)}</Swap></AppWindow>;
  const showPhone = !!phone && t >= phone.at;
  return (
    <div className="relative h-full">
      <div className="relative h-full overflow-hidden @3xl:hidden">
        {win}
        {phone && showPhone && t < phone.until && (
          <div className="absolute inset-0 z-10 overflow-hidden bg-(--d-paper)">
            <div className="absolute inset-0 opacity-60">{phone.behind}</div>
            {phone.node(t, true)}
          </div>
        )}
      </div>
      <div className="hidden h-full @3xl:flex">
        <div className="min-w-0 flex-1">{win}</div>
        {phone && (
          <div className="dm-t flex shrink-0 items-center justify-center overflow-hidden border-s border-(--d-line)" style={{ width: showPhone ? 262 : 0, opacity: showPhone ? 1 : 0 }}>
            <PhoneFrame className="h-full max-h-[500px]" width={230}>
              <div className="relative h-full overflow-hidden"><div className="absolute inset-0 opacity-60">{phone.behind}</div>{showPhone && phone.node(t, false)}</div>
            </PhoneFrame>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- the phone approval sheet ---------- */

export type SheetSpec = {
  app: AppKey; question: string; sub: string; lines: Array<[string, string]>; card: string; confirm: string; faceLabel: string; signedLabel: string; cardLabel: string; approveLabel: string; notNow: string;
  limit: { label: string; before: number; amount: number; max: number; over?: boolean; note: string; usedFmt: (used: number, max: number) => string };
  receipt: { label: string; amount: string; rows: Array<[string, string]>; foot: string };
};
export type SheetTiming = { sheet: number; press: number; scan: number; signed: number; receipt: number };

export function ApprovalSheet({ t, T, spec, compact }: { t: number; T: SheetTiming; spec: SheetSpec; compact: boolean }) {
  const L = spec.limit;
  const used = L.before + L.amount * ease(t, T.sheet + 700, T.sheet + 1700);
  const scale = Math.max(L.max, L.before + L.amount);
  const over = !!L.over && used > L.max;
  const signed = t >= T.signed;
  const scanning = t >= T.scan;
  return (
    <>
      {t >= T.receipt && (
        <div key="rc" className="dm-card-in absolute inset-0 z-20 flex flex-col items-center justify-center bg-(--d-paper) px-5 text-center">
          <Check size={46} />
          <p className="mt-3 text-[13px] text-(--d-muted)">{spec.receipt.label}</p>
          <p className="text-[30px] font-semibold tracking-[-0.03em] tabular-nums">{spec.receipt.amount}</p>
          <dl className="mt-3 w-full max-w-[260px] divide-y divide-(--d-line) rounded-2xl bg-(--d-mist) px-3 text-start text-[12px]">
            {spec.receipt.rows.map(([k, v]) => <div key={k} className="flex justify-between gap-3 py-1.5"><dt className="text-(--d-muted)">{k}</dt><dd className="truncate font-medium tabular-nums">{v}</dd></div>)}
          </dl>
          <p className="mt-3 text-[11px] text-(--d-muted)">{spec.receipt.foot}</p>
        </div>
      )}
      <div className="absolute inset-0 flex flex-col justify-end">
        <div className="dm-fade absolute inset-0 bg-[color-mix(in_oklab,var(--d-ink)_18%,transparent)]" />
        <div className="dm-sheet relative rounded-t-[24px] bg-(--d-paper) px-3.5 pb-3.5 pt-2 shadow-[0_-10px_40px_-10px_rgba(0,0,0,.25)]">
          <div className="mx-auto mb-2.5 h-1 w-9 rounded-full bg-(--d-line)" />
          <div className="flex items-center gap-2.5">
            <AppTile app={spec.app} size={32} />
            <div className="min-w-0 flex-1 leading-tight"><p className="text-[13.5px] font-semibold leading-[17px]">{spec.question}</p><p className="truncate text-[11.5px] text-(--d-muted)">{spec.sub}</p></div>
          </div>
          {!compact && (
            <dl className="mt-2.5 divide-y divide-(--d-line) text-[12px]">
              {spec.lines.map(([k, v]) => <div key={k} className="flex justify-between gap-2 py-1.5"><dt className="shrink-0 text-(--d-muted)">{k}</dt><dd className="min-w-0 truncate text-end font-medium tabular-nums">{v}</dd></div>)}
            </dl>
          )}
          <dl className="mt-2.5 divide-y divide-(--d-line) rounded-2xl bg-(--d-mist) px-3 text-[12.5px]">
            <div className="flex items-center justify-between py-2"><dt className="text-(--d-muted)">{spec.cardLabel}</dt><dd className="flex items-center gap-1.5 font-medium"><span className="inline-block h-3 w-5 rounded-[3px] bg-[linear-gradient(135deg,#5b4ff5,#5ec8ff)]" />{spec.card}</dd></div>
            <div className="py-2">
              <div className="flex items-center justify-between"><dt className="text-(--d-muted)">{L.label}</dt><dd className="font-medium tabular-nums">{L.usedFmt(Math.round(used), L.max)}</dd></div>
              <div className="relative mt-1.5 h-1.5 overflow-hidden rounded-full bg-(--d-line)">
                <div className={cx("h-full rounded-full", over ? "bg-(--d-warn)" : "bg-(--d-ink)")} style={{ width: `${(used / scale) * 100}%` }} />
                {L.over && <span className="absolute inset-y-0 w-0.5 bg-(--d-paper)" style={{ left: `${(L.max / scale) * 100}%` }} />}
              </div>
              <p className={cx("mt-1 text-[11px]", L.over ? "text-(--d-warn-text)" : "text-(--d-success-text)")}>{L.note}</p>
            </div>
          </dl>
          <div className="mt-2 flex h-[84px] items-center justify-center">
            <div className="dm-stack w-full place-items-center">
              <div className={cx("grid w-full grid-cols-[1fr_2fr] gap-2", scanning && "is-gone")}>
                <ActButton t={t} tone="two" className="h-10 text-[13.5px]">{spec.notNow}</ActButton>
                <ActButton t={t} at={T.press} className="h-10 text-[13.5px]">{spec.confirm}</ActButton>
              </div>
              <div className={cx(!scanning && "is-off")}>
                <div className="flex flex-col items-center gap-2 py-1">
                  <div className={cx("relative flex size-16 items-center justify-center overflow-hidden rounded-[20px] dm-t", signed ? "bg-(--d-success) text-white" : "bg-(--d-mist) text-(--d-iris)")}>
                    {signed ? <Ico name="check" size={30} stroke={2.6} className="dm-pop" /> : <Ico name="face" size={34} stroke={1.6} />}
                    {!signed && <span className="absolute inset-x-2 h-6 bg-gradient-to-b from-transparent via-[color-mix(in_oklab,var(--d-sky)_55%,transparent)] to-transparent" style={{ animation: "dm-scan 1.1s ease-in-out infinite alternate" }} />}
                  </div>
                  <p className={cx("text-[12.5px] font-medium", signed ? "text-(--d-success-text)" : "text-(--d-muted)")}>{signed ? spec.signedLabel : spec.faceLabel}</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

/** What sits behind the sheet on the phone: the thing being paid for. */
export function SheetBehind({ title, rows, due }: { title: string; rows: Array<[string, string]>; due: [string, string] }) {
  return (
    <div className="absolute inset-0 flex flex-col gap-2 p-3">
      <p className="text-[15px] font-semibold tracking-[-0.01em]">{title}</p>
      <div className="rounded-2xl border border-(--d-line) bg-(--d-cloud) p-3">
        {rows.map(([a, b]) => <p key={a} className="flex justify-between gap-2 py-0.5 text-[12px]"><span className="text-(--d-muted)">{a}</span><span className="truncate font-medium">{b}</span></p>)}
        <p className="mt-2 flex items-center justify-between rounded-xl bg-(--d-mist) px-2.5 py-1.5 text-[11.5px]"><span className="text-(--d-muted)">{due[0]}</span><span className="font-medium tabular-nums text-(--d-warn-text)">{due[1]}</span></p>
      </div>
    </div>
  );
}

/* ---------- panels ---------- */

export type ThreadMsg = { who: string; hue: string; time: string; text: ReactNode; at: number; lit?: [number, number]; me?: boolean; by?: string };

/** A group chat (WhatsApp-style): their messages, Vixi's highlight on the lines it reads, and your reply sent by Vixi. */
export function ThreadPanel({ t, msgs }: { t: number; msgs: ThreadMsg[] }) {
  const feed = useFitAnchor<HTMLDivElement>();
  return (
    <div ref={feed} className="flex h-full min-h-0 flex-col justify-end gap-2 overflow-hidden bg-(--d-cloud) p-2.5 @3xl:p-4">
      {msgs.filter((m) => t >= m.at).map((m, i) => m.me ? (
        <div key={i} className="dm-rise flex flex-col items-end gap-0.5">
          <p className="max-w-[86%] rounded-[16px] rounded-ee-[5px] bg-(--d-ink) px-3 py-1.5 text-[12.5px] leading-[17px] text-(--d-on-ink) @3xl:text-[13px]">{m.text}</p>
          {m.by && <span className="inline-flex items-center gap-1 text-[10.5px] text-(--d-muted)"><Ico name="sparkle" size={9} />{m.by}</span>}
        </div>
      ) : (
        <div key={i} className="dm-rise flex items-end gap-2">
          <Person name={m.who} hue={m.hue} size={26} />
          <div className="min-w-0 max-w-[84%]">
            <p className="text-[10.5px] text-(--d-muted)"><b className="font-semibold text-(--d-ink)">{m.who}</b> {m.time}</p>
            <p className={cx("mt-0.5 rounded-[16px] rounded-es-[5px] px-3 py-1.5 text-[12.5px] leading-[17px] dm-t @3xl:text-[13px]", m.lit && t >= m.lit[0] && t < m.lit[1] ? "bg-(--d-iris-soft) text-(--d-iris-text) dm-sel" : "border border-(--d-line) bg-(--d-paper)")}>{m.text}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

export type CalDay = { d: string; n: string; ev: Array<{ text: string; at?: number; tone?: "busy" | "new" }>; freeAt?: number; freeUntil?: number };

/** A few days side by side: busy events, the free day Vixi picks, and the events it adds. */
export function CalPanel({ t, days, free }: { t: number; days: CalDay[]; free: string }) {
  return (
    <Body className={cx("grid gap-1.5 @3xl:gap-2.5", days.length === 4 ? "grid-cols-4" : "grid-cols-3")}>
      {days.map((day) => {
        const isFree = day.freeAt !== undefined && t >= day.freeAt && (day.freeUntil === undefined || t < day.freeUntil);
        return (
          <div key={day.n} className={cx("flex min-w-0 flex-col gap-1.5 rounded-[14px] border p-1.5 dm-t @3xl:p-2.5", isFree ? "dm-sel border-transparent bg-(--d-cloud)" : "border-(--d-line)")}>
            <div className="text-center leading-tight"><p className="text-[10.5px] text-(--d-muted) @3xl:text-[11.5px]">{day.d}</p><p className="text-[16px] font-semibold tabular-nums @3xl:text-[22px]">{day.n}</p></div>
            {day.ev.filter((e) => on(t, e.at)).map((e) => (
              <p key={e.text} className={cx("rounded-lg px-1.5 py-1 text-[10.5px] leading-[13px] @3xl:text-[11.5px] @3xl:leading-[15px]", e.tone === "new" ? "dm-pop bg-(--d-success-soft) font-medium text-(--d-success-text)" : "bg-(--d-mist) text-(--d-muted)")}>{e.text}</p>
            ))}
            {isFree && <p className="dm-pop mt-auto rounded-lg bg-(--d-iris-soft) py-1 text-center text-[11px] font-medium text-(--d-iris-text)">{free}</p>}
          </div>
        );
      })}
    </Body>
  );
}

export type MemRow = { icon: string; k: string; v: string; litAt: number };
/** What Vixi remembers and is using right now: each line lights up when it is applied. */
export function MemPanel({ t, rows, used, foot }: { t: number; rows: MemRow[]; used: string; foot?: string }) {
  return (
    <Body>
      <ul className="flex flex-col gap-1.5 @3xl:my-auto @3xl:gap-2.5">
        {rows.map((m) => {
          const lit = t >= m.litAt;
          return (
            <li key={m.k} className={cx("flex items-center gap-2.5 rounded-xl px-3 py-2 dm-t @3xl:py-3", lit ? "dm-sel bg-(--d-cloud)" : "bg-(--d-mist)")}>
              <Ico name={m.icon} size={16} className={cx("shrink-0 dm-t", lit ? "text-(--d-iris)" : "text-(--d-muted)")} />
              <div className="min-w-0 flex-1 leading-tight"><p className="truncate text-[11px] text-(--d-muted)">{m.k}</p><p className="truncate text-[13px] font-semibold">{m.v}</p></div>
              <span className={cx("shrink-0 text-[10.5px] font-medium text-(--d-iris-text) dm-t", lit ? "opacity-100" : "opacity-0")}>{used}</span>
            </li>
          );
        })}
      </ul>
      {foot && <p className="mt-auto hidden text-[11.5px] text-(--d-muted) @3xl:block"><Ico name="eye" size={12} className="me-1 inline align-[-2px]" />{foot}</p>}
    </Body>
  );
}

export const Badge = ({ text, hue }: { text: string; hue?: string }) => (
  <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-(--d-mist) text-[11.5px] font-semibold text-(--d-muted)" style={hue ? { background: hue, color: "#fff" } : undefined}>{text}</span>
);
export const IconBadge = ({ name }: { name: string }) => (
  <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-(--d-mist) text-(--d-muted)"><Ico name={name} size={16} /></span>
);

/** A list panel: `rows` use the shared Rows; `foot` lands at the bottom (a result, a total). */
export function ListPanel({ t, rows, foot, head }: { t: number; rows: ListRow[]; foot?: ReactNode; head?: ReactNode }) {
  return (
    <Body>
      {head}
      <Rows t={t} rows={rows} />
      {foot && <div className="mt-auto">{foot}</div>}
    </Body>
  );
}

/** A small stat: label, big number, delta. */
export function Stat({ label, value, sub, tone = "plain", at, t }: { label: string; value: string; sub?: string; tone?: "plain" | "success" | "danger"; at: number; t: number }) {
  return (
    <div className={cx("min-w-0 rounded-[14px] border border-(--d-line) px-2.5 py-2 dm-t @3xl:px-3", on(t, at) ? "opacity-100" : "translate-y-1 opacity-0")}>
      <p className="truncate text-[10.5px] text-(--d-muted) @3xl:text-[11.5px]">{label}</p>
      <p className="text-[17px] font-semibold leading-tight tracking-[-0.02em] tabular-nums @3xl:text-[22px]">{value}</p>
      {sub && <p className={cx("truncate text-[10.5px] font-medium @3xl:text-[11.5px]", tone === "success" ? "text-(--d-success-text)" : tone === "danger" ? "text-(--d-danger-text)" : "text-(--d-muted)")}>{sub}</p>}
    </div>
  );
}

export function Spark({ t, at, points, labels, caption }: { t: number; at: number; points: number[]; labels: string[]; caption: string }) {
  const max = Math.max(...points), min = Math.min(...points);
  const xs = points.map((_, i) => (i / (points.length - 1)) * 100);
  const ys = points.map((p) => 30 - ((p - min) / (max - min || 1)) * 24);
  const d = xs.map((x, i) => `${i ? "L" : "M"}${x.toFixed(1)} ${ys[i].toFixed(1)}`).join(" ");
  const p = prog(t, at, at + 1400);
  return (
    <div className="min-h-0 flex-1 rounded-[14px] border border-(--d-line) p-2.5 @3xl:p-3">
      <p className="text-[11px] text-(--d-muted) @3xl:text-[11.5px]">{caption}</p>
      <svg viewBox="0 0 100 34" preserveAspectRatio="none" className="mt-1 h-[calc(100%-38px)] min-h-[40px] w-full overflow-visible" aria-hidden>
        <path d={`${d} L100 34 L0 34Z`} fill="var(--d-iris)" opacity={0.08 * p} />
        <path d={d} pathLength={1} fill="none" stroke="var(--d-iris)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" strokeDasharray="1" strokeDashoffset={1 - p} />
      </svg>
      <div className="flex justify-between text-[10px] text-(--d-muted)">{labels.map((l, i) => <span key={i}>{l}</span>)}</div>
    </div>
  );
}

export type StockRow = { n: string; on: number; point: number; at: number; lowAt: number; pickAt?: number; chip: string };
/** Inventory table: on hand against the reorder point; low rows turn red, then are picked for the restock. */
export function StockPanel({ t, rows, cols }: { t: number; rows: StockRow[]; cols: [string, string, string] }) {
  return (
    <Body>
      <div className="grid grid-cols-[1fr_46px_62px] gap-2 whitespace-nowrap px-2.5 text-[10.5px] font-medium text-(--d-muted) @3xl:grid-cols-[1fr_70px_80px_64px]">
        <span>{cols[0]}</span><span className="text-end">{cols[1]}</span><span className="text-end">{cols[2]}</span><span className="hidden @3xl:block" />
      </div>
      <ul className="flex flex-col gap-1.5 @3xl:gap-2">
        {rows.map((r) => {
          const low = t >= r.lowAt;
          const picked = r.pickAt !== undefined && t >= r.pickAt;
          return (
            <li key={r.n} className={cx("grid grid-cols-[1fr_46px_62px] items-center gap-2 rounded-[14px] border px-2.5 py-2 dm-t @3xl:grid-cols-[1fr_70px_80px_64px] @3xl:py-3", on(t, r.at) ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0", picked ? "dm-sel border-transparent bg-(--d-cloud)" : low ? "border-[color-mix(in_oklab,var(--d-danger)_35%,var(--d-line))] bg-(--d-danger-soft)" : "border-(--d-line)")}>
              <span className="min-w-0 truncate text-[12.5px] font-semibold @3xl:text-[13.5px]">{r.n}</span>
              <span className={cx("text-end text-[13px] font-semibold tabular-nums dm-t", low ? "text-(--d-danger-text)" : "")}>{r.on}</span>
              <span className="text-end text-[12.5px] tabular-nums text-(--d-muted)">{r.point}</span>
              <span className="hidden justify-end @3xl:flex"><Chip tone={picked ? "iris" : low ? "danger" : "plain"}>{r.chip}</Chip></span>
            </li>
          );
        })}
      </ul>
    </Body>
  );
}

/** An email card: from, subject and a few lines (the supplier quote, the launch email). */
export function MailCard({ from, hue, subject, meta, children, chip }: { from: string; hue: string; subject: string; meta?: string; children: ReactNode; chip?: ReactNode }) {
  return (
    <div className="dm-rise flex min-h-0 flex-col gap-2 rounded-[14px] border border-(--d-line) bg-(--d-cloud) p-3">
      <div className="flex items-center gap-2.5">
        <Person name={from} hue={hue} size={30} />
        <div className="min-w-0 flex-1 leading-tight"><p className="truncate text-[13px] font-semibold">{subject}</p><p className="truncate text-[11.5px] text-(--d-muted)">{from}{meta && ` · ${meta}`}</p></div>
        {chip}
      </div>
      {children}
    </div>
  );
}

export function LineItems({ t, rows, total, at }: { t: number; rows: Array<[string, string, string?]>; total?: [string, string]; at: number }) {
  return (
    <dl className="divide-y divide-(--d-line) rounded-xl bg-(--d-paper) px-3 text-[12.5px]">
      {rows.map(([a, b], i) => (
        <div key={a} className={cx("flex justify-between gap-3 py-1.5 dm-t", t >= at + i * 300 ? "opacity-100" : "opacity-0")}><dt className="min-w-0 truncate text-(--d-muted)">{a}</dt><dd className="shrink-0 font-medium tabular-nums">{b}</dd></div>
      ))}
      {total && <div className={cx("flex justify-between gap-3 py-2 text-[13.5px] font-semibold dm-t", t >= at + rows.length * 300 ? "opacity-100" : "opacity-0")}><dt>{total[0]}</dt><dd className="tabular-nums">{total[1]}</dd></div>}
    </dl>
  );
}

/** Lands after a purchase: ordered / paid, with the follow-through under it. */
export function Done({ title, sub }: { title: string; sub?: string }) {
  return <Landed tone="success" icon={<Check size={26} />} title={title} sub={sub} />;
}

export { Check, Landed, Rows };
export type { ListRow };
