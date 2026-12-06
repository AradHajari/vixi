/**
 * Generic, data-driven app surfaces for the scenario films. Each is a pure function of `t` (like the original
 * scenes), styled with the same tokens, so every scenario keeps the house look with its own data.
 */
import type { ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { AppTile, Ico, type AppKey } from "../icons";
import { Fit } from "../fit";
import { ActButton, AppWindow, Chip, Collapse, Person, Spinner, Wave, cx, pressState } from "../kit";
import { Swap } from "../swap";
import { PhoneFrame } from "../phone";
import { ease, prog, typed } from "../timeline";

const on = (t: number, at?: number, until?: number) => (at === undefined || t >= at) && (until === undefined || t < until);

/* ---------- mail ---------- */

export type MailRow = { from: string; subj: string; time: string; hue: string; at?: number; until?: number; hitAt?: number; unread?: boolean; attach?: boolean };
export type MailOpen = { at: number; until?: number; from: string; hue: string; subject: string; date: string; body: (t: number) => ReactNode; attach?: { name: string; meta: string; litAt?: number } };
export type MailDraft = { at: number; typeAt: number; to: string; subject: string; text: string; attach?: string; sentAt?: number; cps?: number; /** Button label (default Send, or Forward with an attachment). */ action?: string };

export function MailSurface({ t, label, count, query, rows, open, draft }: {
  t: number; label: string; count?: (t: number) => ReactNode; query?: { text: string; at: number; until?: number }; rows: MailRow[]; open?: MailOpen; draft?: MailDraft;
}) {
  const tr = useT("demos.surfaces.mail");
  const opened = open && on(t, open.at, open.until);
  const q = query && on(t, query.at, query.until) ? typed(query.text, t, query.at, 26) : "";
  return (
    <AppWindow app="gmail" title={<>{label}{count && <span className="font-normal tabular-nums text-(--d-muted)"> · {count(t)}</span>}</>} right={<Ico name="search" size={15} className="text-(--d-muted)" />}>
      <div className="flex h-full flex-col">
        <div className="px-3 pt-3">
          <div className={cx("flex h-9 items-center gap-2 rounded-xl border px-3 text-[12.5px] dm-t", q ? "border-[color-mix(in_oklab,var(--d-iris)_35%,transparent)] bg-(--d-paper)" : "border-transparent bg-(--d-mist)")}>
            <Ico name="search" size={13} className="text-(--d-muted)" />
            {q ? <span className="min-w-0 flex-1 truncate">{q}{q.length < (query?.text.length ?? 0) && <span className="dm-caret text-(--d-iris)" />}</span> : <span className="text-(--d-muted)">{tr("search")}</span>}
          </div>
        </div>
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <Swap k={opened ? "open" : "list"} className="h-full">
          {opened ? (
            <div className="flex h-full flex-col px-4 pt-3">
              <p className="flex items-center gap-1.5 text-[11.5px] text-(--d-muted)"><Ico name="chevron" size={13} className="rotate-180 rtl:rotate-0" />{tr("back")}</p>
              <p className="mt-2 text-[15px] font-semibold leading-snug tracking-[-0.01em]">{open.subject}</p>
              <div className="mt-2 flex items-center gap-2.5">
                <Person name={open.from} hue={open.hue} size={28} />
                <div className="min-w-0 flex-1 leading-tight"><p className="truncate text-[12.5px] font-semibold">{open.from}</p><p className="truncate text-[11px] text-(--d-muted)">{tr("toYou", { date: open.date })}</p></div>
              </div>
              <div className="mt-3 text-[12.5px] leading-[19px] @3xl:text-[13px] @3xl:leading-[20px]">{open.body(t)}</div>
              {open.attach && (
                <div className={cx("mt-3 flex w-fit items-center gap-2.5 rounded-xl border px-3 py-2 dm-t", open.attach.litAt !== undefined && t >= open.attach.litAt ? "dm-sel border-transparent bg-(--d-cloud)" : "border-(--d-line)")}>
                  <span className="inline-flex h-8 w-7 items-center justify-center rounded-[5px] bg-(--d-danger-soft) text-[8.5px] font-bold text-(--d-danger-text)">PDF</span>
                  <div className="leading-tight"><p className="text-[12.5px] font-semibold">{open.attach.name}</p><p className="text-[11px] text-(--d-muted)">{open.attach.meta}</p></div>
                </div>
              )}
            </div>
          ) : (
            <ul className="dm-stagger mt-1">
              {rows.map((r) => {
                const shown = on(t, r.at, r.until);
                const hit = r.hitAt !== undefined && t >= r.hitAt;
                return (
                  <li key={r.from + r.subj} className={cx("grid grid-cols-[minmax(0,1fr)] dm-t", shown ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
                    <div className="min-h-0 overflow-hidden">
                      <div className={cx("mx-1.5 flex items-center gap-3 rounded-xl border-b border-(--d-line) px-2.5 py-2.5 dm-t", hit && "dm-sel border-transparent bg-(--d-cloud)")}>
                        <Person name={r.from} hue={r.hue} size={30} />
                        <div className="min-w-0 flex-1 leading-tight">
                          <p className="flex items-center gap-2 text-[13px]">
                            <span className={cx("truncate", r.unread && "font-semibold")}>{r.from}</span>
                            <span className="ms-auto shrink-0 text-[11px] text-(--d-muted)">{r.time}</span>
                          </p>
                          <p className="mt-0.5 flex items-center gap-1.5 text-[12px] text-(--d-muted)">
                            {r.attach && <Ico name="link" size={11} className="shrink-0" />}
                            <span className="truncate">{r.subj}</span>
                          </p>
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          </Swap>
          {draft && t >= draft.at && (
            // Once sent, the sheet shows "Sent" for a moment, then slides away (an exit, not an abrupt unmount).
            <div key="draft" className={cx("absolute inset-x-3 bottom-3 dm-t", draft.sentAt !== undefined && t >= draft.sentAt + 1500 && "pointer-events-none translate-y-1.5 opacity-0")}>
            <div className="dm-sheet rounded-[14px] border border-(--d-line) bg-(--d-cloud) p-3 shadow-[var(--d-raise)]">
              {(() => {
                const sent = draft.sentAt !== undefined && t >= draft.sentAt;
                const body = typed(draft.text, t, draft.typeAt, draft.cps ?? 60);
                return (
                  <>
                    <Collapse open={!sent}>
                      <p className="flex items-center gap-1.5 text-[11.5px] text-(--d-muted)"><Ico name="pen" size={12} /><span className="truncate">{tr("draftTo", { to: draft.to, subject: draft.subject })}</span></p>
                      <p className="mt-1.5 min-h-[38px] text-[12.5px] leading-[19px] @3xl:text-[13px]">
                        {body}
                        {body.length < draft.text.length && <span className="dm-caret text-(--d-iris)" />}
                      </p>
                      <div className="mt-2 flex items-center gap-2">
                        {draft.attach && <Chip><Ico name="file" size={11} />{draft.attach}</Chip>}
                        {draft.sentAt !== undefined && <ActButton t={t} at={draft.sentAt} className="ms-auto h-7 px-3 text-[12.5px]">{draft.action ?? (draft.attach ? tr("forward") : tr("send"))}</ActButton>}
                      </div>
                    </Collapse>
                    <Collapse open={sent}>
                      <p className="flex items-center justify-center gap-2 text-[12.5px] font-medium leading-[18px] text-(--d-success-text)"><Ico name="check" size={14} stroke={2.6} />{draft.attach ? tr("forwardedTo", { to: draft.to }) : tr("sentTo", { to: draft.to })}</p>
                    </Collapse>
                  </>
                );
              })()}
            </div>
            </div>
          )}
        </div>
      </div>
    </AppWindow>
  );
}

/** A lit phrase inside a mail body: highlighted once Vixi has read it. */
export function Lit({ t, at, children }: { t: number; at: number; children: ReactNode }) {
  return <span className={cx("rounded px-0.5 dm-t", t >= at ? "bg-(--d-iris-soft) text-(--d-iris-text)" : "")}>{children}</span>;
}

/* ---------- calendar ---------- */

export type CalEv = {
  d: number; s: number; e: number; label: string; sub?: string;
  kind?: "mine" | "new" | "flight" | "focus" | "busy";
  at?: number; until?: number;
  /** From this moment the event shows as a dashed ghost (it is being moved away). */
  ghostAt?: number;
};

export function WeekSurface({ t, title, sub, right, days, start, end, events, band, foot }: {
  t: number; title: string; sub?: string; right?: ReactNode; days: string[]; start: number; end: number; events: CalEv[];
  band?: { at: number; s: number; e: number; label: string };
  /** A fixed strip under the grid (follow-through: replies sent, posted in Slack). */
  foot?: ReactNode;
}) {
  const n = days.length;
  const pos = (ev: { d: number; s: number; e: number }) => ({
    insetInlineStart: `${(ev.d / n) * 100}%`, width: `${100 / n}%`,
    top: `${((ev.s - start) / (end - start)) * 100}%`, height: `${((ev.e - ev.s) / (end - start)) * 100}%`,
  });
  const hour = (h: number) => `${((Math.floor(h) + 11) % 12) + 1}${h < 12 ? "" : ""}`;
  return (
    <AppWindow app="calendar" title={<>{title}{sub && <span className="font-normal text-(--d-muted)"> · {sub}</span>}</>} right={right}>
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 border-b border-(--d-line) ps-8 text-[10.5px] font-medium text-(--d-muted) @3xl:ps-10 @3xl:text-[11.5px]">
          {days.map((d) => <div key={d} className="flex-1 py-1.5 text-center">{d}</div>)}
        </div>
        <div className="relative min-h-0 flex-1 ps-8 @3xl:ps-10">
          {Array.from({ length: end - start }, (_, i) => (
            <div key={i} className="absolute inset-x-0 border-t border-(--d-line)" style={{ top: `${(i / (end - start)) * 100}%` }}>
              <span className="absolute start-1 -translate-y-1/2 bg-(--d-paper) pe-1 text-[9.5px] tabular-nums text-(--d-muted) @3xl:start-1.5 @3xl:text-[10.5px]">{i === 0 ? "" : hour(start + i)}</span>
            </div>
          ))}
          <div className="absolute inset-y-0 start-8 end-0 @3xl:start-10">
            {Array.from({ length: n - 1 }, (_, i) => <div key={i} className="absolute inset-y-0 border-s border-(--d-line)" style={{ insetInlineStart: `${((i + 1) / n) * 100}%` }} />)}
            {band && (
              <div className={cx("absolute inset-x-0 flex items-start justify-end bg-(--d-iris-soft) pe-2 pt-0.5 dm-t-slow", t >= band.at ? "opacity-100" : "opacity-0")} style={{ top: `${((band.s - start) / (end - start)) * 100}%`, height: `${((band.e - band.s) / (end - start)) * 100}%` }}>
                <span className="text-[10px] font-medium text-(--d-iris-text)">{band.label}</span>
              </div>
            )}
            {events.map((ev, i) => {
              const shown = on(t, ev.at, ev.until);
              const ghost = ev.ghostAt !== undefined && t >= ev.ghostAt;
              const k = ev.kind ?? "mine";
              const landing = (k === "new" || k === "focus") && ev.at !== undefined;
              if (landing && !shown) return null;
              return (
                <div key={i} className={cx("absolute p-[2px]", landing ? "dm-land z-10" : "dm-t", !landing && (shown ? "opacity-100" : "opacity-0"))} style={pos(ev)}>
                  {k === "new" && <div className="dm-glow-soft absolute inset-1 rounded-lg" />}
                  <div className={cx("relative h-full overflow-hidden rounded-md px-1 py-0.5 text-[9.5px] font-medium leading-tight dm-t @3xl:px-1.5 @3xl:text-[11px]",
                    ghost ? "border border-dashed border-(--d-muted) bg-transparent text-(--d-muted) dm-dim" :
                    k === "new" ? "rounded-lg bg-(--d-ink) text-(--d-on-ink) shadow-[var(--d-raise)]" :
                    k === "focus" ? "border-s-2 border-(--d-iris) bg-(--d-iris-soft) text-(--d-iris-text)" :
                    k === "flight" ? "border-s-2 border-(--d-sky) bg-[color-mix(in_oklab,var(--d-sky)_16%,var(--d-paper))]" :
                    k === "busy" ? "dm-hatch text-(--d-muted) opacity-40" :
                    "border-s-2 border-(--d-muted) bg-[color-mix(in_oklab,var(--d-muted)_14%,var(--d-paper))]")}>
                    {k !== "busy" && <>
                      <p className={cx("truncate", ghost && "line-through", k === "new" && "font-semibold")}>{k === "flight" && <Ico name="plane" size={10} className="me-0.5 inline align-[-1px] rtl:-scale-x-100" />}{ev.label}</p>
                      {ev.sub && <p className="hidden truncate text-[10px] font-normal opacity-70 @3xl:block">{ev.sub}</p>}
                    </>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        {foot && <div className="relative flex h-12 shrink-0 items-center gap-2.5 border-t border-(--d-line) bg-(--d-cloud) px-3.5">{foot}</div>}
      </div>
    </AppWindow>
  );
}

/* ---------- lists (search results, stores, files, PRs…) ---------- */

export type ListRow = {
  key: string; lead: ReactNode; title: ReactNode; sub?: ReactNode;
  right?: ReactNode | ((t: number) => ReactNode);
  at?: number; until?: number; pickAt?: number; dimAt?: number; litAt?: [number, number];
};

export function Rows({ t, rows, className }: { t: number; rows: ListRow[]; className?: string }) {
  return (
    <ul className={cx("flex flex-col gap-1.5 @3xl:gap-2", className)}>
      {rows.map((r) => {
        const shown = on(t, r.at, r.until);
        const picked = r.pickAt !== undefined && t >= r.pickAt;
        const dim = r.dimAt !== undefined && t >= r.dimAt;
        const lit = r.litAt && t >= r.litAt[0] && t < r.litAt[1];
        return (
          <li key={r.key} className={cx("flex items-center gap-3 rounded-[14px] border px-3 py-2 dm-t @3xl:py-2.5", shown ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0",
            picked ? "dm-sel border-transparent bg-(--d-cloud)" : lit ? "border-transparent bg-(--d-iris-soft)" : "border-(--d-line)", dim && "opacity-45")}>
            {r.lead}
            <div className="min-w-0 flex-1 leading-tight">
              <p className="truncate text-[13px] font-semibold @3xl:text-[13.5px]">{r.title}</p>
              {r.sub && <p className="mt-0.5 truncate text-[11.5px] text-(--d-muted)">{r.sub}</p>}
            </div>
            {typeof r.right === "function" ? r.right(t) : r.right}
          </li>
        );
      })}
    </ul>
  );
}

/** A browser window that Vixi drives (address bar + "Vixi is driving"). */
export function BrowserWindow({ url, done, children }: { url: string; done?: boolean; children: ReactNode }) {
  const tr = useT("demos.surfaces");
  return (
    <div className="flex h-full flex-col overflow-hidden dm-surface bg-(--d-paper)">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-(--d-line) px-3">
        <span className="flex gap-1" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="size-2 rounded-full bg-(--d-line)" />)}</span>
        <div className="mx-auto flex h-7 min-w-0 max-w-[340px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-(--d-mist) px-3 text-[11.5px] text-(--d-muted)">
          <Ico name="lock" size={11} /><span className="truncate" dir="ltr">{url}</span>
        </div>
        <span className="hidden items-center gap-1 rounded-full bg-(--d-iris-soft) px-2 py-0.5 text-[10.5px] font-medium text-(--d-iris-text) @3xl:inline-flex">
          {done ? <Ico name="check" size={10} stroke={2.6} /> : <Spinner size={9} />}{tr("driving")}
        </span>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden p-3 @3xl:p-4">{children}</div>
    </div>
  );
}

/** A result that lands at the bottom of a surface (booked, ordered, posted…). */
export function Landed({ icon, title, sub, right, tone = "plain" }: { icon: ReactNode; title: ReactNode; sub?: ReactNode; right?: ReactNode; tone?: "plain" | "success" }) {
  return (
    <div className="dm-land relative">
      <div className={cx("relative flex items-center gap-3 rounded-[14px] px-3 py-2.5", tone === "success" ? "bg-(--d-success-soft)" : "border border-(--d-line) bg-(--d-paper) shadow-[var(--d-raise)]")}>
        {icon}
        <div className="min-w-0 flex-1 leading-tight"><p className="truncate text-[13px] font-semibold">{title}</p>{sub && <p className="truncate text-[11.5px] text-(--d-muted)">{sub}</p>}</div>
        {right}
      </div>
    </div>
  );
}

export const Check = ({ size = 28 }: { size?: number }) => (
  <span className="inline-flex shrink-0 items-center justify-center rounded-full bg-(--d-success) text-white" style={{ width: size, height: size }}><Ico name="check" size={Math.round(size * 0.54)} stroke={2.6} /></span>
);

/* ---------- terminal (Claude Code / Codex) ---------- */

export type TermLine =
  | { at: number; until?: number; cmd: string; cwd?: string }
  | { at: number; until?: number; text: ReactNode; tone?: "dim" | "ok" | "err" | "warn" | "link" | "plain" | "run" }
  | { at: number; until?: number; prompt: string; from?: string };

export type TermSheet = { key: string; from: number; to?: number; node: (t: number) => ReactNode };

const TONE: Record<string, string> = { dim: "text-white/50", ok: "text-[#5fe3b0]", err: "text-[#ff7a7f]", warn: "text-[#ffb38a]", link: "text-[#5ec8ff]", plain: "", run: "text-white/60" };

export function TermSurface({ t, engine, cwd, where, intro, lines, sheets = [], sheetPad = "pb-[150px] @3xl:pb-[176px]" }: {
  t: number; engine: "claude" | "codex"; cwd: string; where?: string; intro: ReactNode[]; lines: TermLine[]; sheets?: TermSheet[]; sheetPad?: string;
}) {
  const tr = useT("demos.surfaces.term");
  const active = sheets.filter((s) => on(t, s.from, s.to));
  const name = engine === "claude" ? "Claude Code" : "Codex";
  return (
    <div className="relative h-full">
      <div className="flex h-full flex-col overflow-hidden dm-surface dm-term">
        <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-term-line) px-3.5">
          <AppTile app={engine} size={22} />
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-[13px] font-semibold">{tr("yours", { name })}</p>
            <p className="truncate text-[11px] text-white/50"><span dir="ltr">{cwd}</span> · {where ?? tr("onYourMac")}</p>
          </div>
          <div className="flex rounded-full bg-white/8 p-0.5 text-[11px] font-medium" role="presentation">
            <span className={cx("rounded-full px-2.5 py-0.5", engine === "claude" ? "bg-white/90 text-[#0e0e13]" : "text-white/55")}>Claude Code</span>
            <span className={cx("rounded-full px-2.5 py-0.5", engine === "codex" ? "bg-white/90 text-[#0e0e13]" : "text-white/55")}>Codex</span>
          </div>
        </div>
        <div dir="ltr" className={cx("flex min-h-0 flex-1 flex-col justify-end overflow-hidden px-4 pt-3 text-left font-mono text-[11.5px] leading-[19px] dm-t @3xl:text-[12.5px] @3xl:leading-[21px]", active.length ? sheetPad : "pb-3")}>
          <div className="flex shrink-0 grow flex-col">
            {intro.map((x, i) => <div key={i} className="whitespace-pre text-white/50">{x}</div>)}
            {lines.map((l, i) => {
              if (!on(t, l.at, l.until)) return null;
              if ("cmd" in l) {
                const txt = typed(l.cmd, t, l.at, 60);
                return <div key={i} className="dm-fade whitespace-pre"><span className="text-white/55">{l.cwd ?? cwd}</span><span className="text-[#8b7cff]"> $ </span>{txt}{txt.length < l.cmd.length && <span className="dm-caret" />}</div>;
              }
              if ("prompt" in l) {
                return (
                  <div key={i} dir="auto" className="dm-fade my-1.5 whitespace-pre-line rounded-[10px] border-l-2 border-[#8b7cff] bg-white/[.04] px-3 py-1.5 font-sans text-[12px] leading-[17px] text-white/85 @3xl:text-[12.5px] @3xl:leading-[18px]">
                    <p className="mb-0.5 flex items-center gap-1.5 text-[10.5px] font-medium text-white/50">{l.from ?? tr("promptFrom")}</p>
                    {l.prompt}
                  </div>
                );
              }
              if (l.tone === "run") return <div key={i} className="flex items-center gap-2 text-white/60"><Spinner size={11} />{l.text}</div>;
              return <div key={i} className={cx("dm-fade whitespace-pre", TONE[l.tone ?? "plain"])}>{l.text}</div>;
            })}
          </div>
        </div>
      </div>
      {active.map((s) => <div key={s.key} className="dm-sheet absolute inset-x-3 bottom-3 rounded-[14px] border border-(--d-line) bg-(--d-paper) shadow-[var(--d-raise)]">{s.node(t)}</div>)}
    </div>
  );
}

/** A unified diff, optionally with one line flagged by Vixi's review. */
export function DiffSheet({ file, add, del, lines, flag, note }: { file: string; add: number; del: number; lines: Array<["+" | "-" | " ", string]>; flag?: number; note?: ReactNode }) {
  return (
    <>
      <div className="flex items-center gap-2 border-b border-(--d-line) px-3 py-2 text-[12px]">
        <Ico name="file" size={14} className="text-(--d-muted)" />
        <span className="truncate font-mono font-medium">{file}</span>
        <span className="ms-auto shrink-0 font-mono" dir="ltr"><span className="text-(--d-success-text)">+{add}</span> <span className="text-(--d-danger-text)">−{del}</span></span>
      </div>
      <pre className="overflow-hidden px-0 py-1.5 font-mono text-[10.5px] leading-[18px] @3xl:text-[11.5px] @3xl:leading-[20px]">
        {lines.map(([k, s], i) => (
          <span key={i} className={cx("block truncate px-3", k === "+" ? "bg-(--d-success-soft) text-(--d-success-text)" : k === "-" ? "bg-(--d-danger-soft) text-(--d-danger-text)" : "text-(--d-muted)", flag === i && "shadow-[inset_2px_0_0_var(--d-warn)]")}>{k === " " ? " " : k} {s}</span>
        ))}
      </pre>
      {note && <p className="flex items-start gap-1.5 border-t border-(--d-line) px-3 py-2 text-[12px] leading-[17px]"><span>{note}</span></p>}
    </>
  );
}

export function PrSheet({ t, title, num, branch, meta, checksAt, chips, reviewer }: { t: number; title: string; num: number; branch: string; meta: string; checksAt: number; chips?: ReactNode; reviewer?: string }) {
  const tr = useT("demos.surfaces.pr");
  return (
    <div className="p-3.5">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 inline-flex size-7 items-center justify-center rounded-full bg-(--d-success-soft) text-(--d-success-text)"><Ico name="pr" size={15} /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-semibold">{title} <span className="font-normal text-(--d-muted)">#{num}</span></p>
          <p className="truncate text-[11.5px] text-(--d-muted)"><span dir="ltr">{branch} → main</span> · {meta}</p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {t >= checksAt ? <Chip tone="success"><Ico name="check" size={11} stroke={2.6} />{tr("checksPassing")}</Chip> : <Chip><Spinner size={10} />{tr("checksRunning")}</Chip>}
        {chips}
        {reviewer && <span className="ms-auto text-[11.5px] text-(--d-muted)">{tr("reviewer", { name: reviewer })}</span>}
      </div>
    </div>
  );
}

/** The prompt Vixi wrote for the coding agent, shown in the chat. */
export function PromptCard({ engine, text }: { engine: "claude" | "codex"; text: string }) {
  const tr = useT("demos.surfaces.term");
  return (
    <div className="rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-2.5">
      <p className="flex items-center gap-1.5 text-[11.5px] text-(--d-muted)"><AppTile app={engine} size={16} />{tr("promptFor", { name: engine === "claude" ? "Claude Code" : "Codex" })}</p>
      <p className="mt-1.5 whitespace-pre-line font-mono text-[11.5px] leading-[17px]">{text}</p>
    </div>
  );
}

/* ---------- channel (Slack) ---------- */

export type Msg = { who: string; hue: string; time: string; text: ReactNode; at?: number; lit?: [number, number]; tuti?: boolean; dim?: boolean; react?: { at: number; text: ReactNode } };

export function ChannelSurface({ t, title, sub, msgs, divider, composer, sheet }: {
  t: number; title: string; sub?: string; msgs: Msg[]; divider?: { label: string; before: number };
  composer: { placeholder: string; text?: string; typeAt?: number; until?: number }; sheet?: { at: number; until?: number; node: (t: number) => ReactNode };
}) {
  const tr = useT("demos.surfaces.channel");
  const draft = composer.text && composer.typeAt !== undefined && on(t, composer.typeAt, composer.until) ? typed(composer.text, t, composer.typeAt, 55) : "";
  return (
    <div className="relative h-full">
      <div className="flex h-full flex-col overflow-hidden dm-surface bg-(--d-paper)">
        <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
          <AppTile app="slack" size={22} />
          <p className="flex-1 truncate text-[13px] font-semibold">{title}{sub && <span className="font-normal text-(--d-muted)"> · {sub}</span>}</p>
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col justify-end gap-0.5 overflow-hidden px-1 pb-2">
          {msgs.map((m, i) => {
            if (m.at !== undefined && t < m.at) return null;
            const lit = m.lit && t >= m.lit[0] && t < m.lit[1];
            return (
              <div key={i}>
                {divider && divider.before === i && (
                  <p className="my-1 flex items-center gap-2 px-2.5 text-[10.5px] font-medium text-(--d-iris)"><span className="h-px flex-1 bg-[color-mix(in_oklab,var(--d-iris)_35%,transparent)]" />{divider.label}<span className="h-px flex-1 bg-[color-mix(in_oklab,var(--d-iris)_35%,transparent)]" /></p>
                )}
                <div className={cx("flex gap-2.5 rounded-xl px-2.5 py-1.5 dm-t", m.at !== undefined && "dm-rise", lit && "bg-(--d-iris-soft)", m.dim && "opacity-70")}>
                  <Person name={m.who} hue={m.hue} size={30} />
                  <div className="min-w-0 leading-tight">
                    <p className="flex items-center gap-1.5 text-[12.5px]"><b>{m.who}</b>{m.tuti && <span className="inline-flex items-center gap-1 rounded-full bg-(--d-mist) px-1.5 text-[10px] text-(--d-muted)">{tr("sentByTuti")}</span>}<span className="text-[10.5px] text-(--d-muted)">{m.time}</span></p>
                    <div className="mt-0.5 text-[12.5px] leading-[17px] @3xl:text-[13px] @3xl:leading-[18px]">{m.text}</div>
                    {m.react && t >= m.react.at && <p className="dm-pop mt-1 inline-flex items-center gap-1 rounded-full border border-(--d-line) px-1.5 text-[11px]">{m.react.text}</p>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        <div className="px-3 pb-3">
          <div className={cx("flex h-10 items-center gap-2 rounded-xl border px-3 text-[12.5px] dm-t", draft ? "border-[color-mix(in_oklab,var(--d-iris)_40%,transparent)]" : "border-(--d-line)")}>
            {draft ? <span className="min-w-0 flex-1 truncate">{draft}<span className="dm-caret text-(--d-iris)" /></span> : <span className="flex-1 text-(--d-muted)">{composer.placeholder}</span>}
            {draft && <span className="hidden items-center gap-1 text-[10.5px] text-(--d-iris) @3xl:inline-flex">{tr("draftedByTuti")}</span>}
            {composer.text && composer.until !== undefined && (
              <span className={cx("dm-btn dm-btn-go -me-1.5 size-7 shrink-0", draft ? "opacity-100" : "opacity-40", pressState(t, composer.until))} aria-hidden><Ico name="send" size={13} stroke={2.2} /></span>
            )}
          </div>
        </div>
      </div>
      {sheet && on(t, sheet.at, sheet.until) && <div className="dm-sheet absolute inset-x-3 bottom-[64px] rounded-[14px] border border-(--d-line) bg-(--d-paper) p-3 shadow-[var(--d-raise)]">{sheet.node(t)}</div>}
    </div>
  );
}

export const Mention = ({ children }: { children: ReactNode }) => <span className="rounded bg-(--d-iris-soft) px-0.5 text-(--d-iris-text)">{children}</span>;

/* ---------- payments (approval sheet on your phone) ---------- */

export type PayTiming = { sheet: number; press: number; scan: number; signed: number; receipt: number };
export type PaySpec = {
  app: AppKey; question: string; sub: string; card?: string;
  limit: { label: string; before: number; amount: number; max: number; over?: boolean; note: string };
  confirm?: string;
  receipt: { label: string; amount: string; rows: Array<[string, string]>; foot: string };
};

function FaceScan({ t, signedAt }: { t: number; signedAt: number }) {
  const tr = useT("demos.surfaces.pay");
  const signed = t >= signedAt;
  return (
    <div className="flex flex-col items-center gap-2 py-1">
      <div className={cx("relative flex size-16 items-center justify-center overflow-hidden rounded-[20px] dm-t", signed ? "bg-(--d-success) text-white" : "bg-(--d-mist) text-(--d-iris)")}>
        {signed ? <Ico name="check" size={30} stroke={2.6} className="dm-pop" /> : <Ico name="face" size={34} stroke={1.6} className="relative" />}
        {!signed && <span className="absolute inset-x-2 h-6 bg-gradient-to-b from-transparent via-[color-mix(in_oklab,var(--d-sky)_55%,transparent)] to-transparent" style={{ animation: "dm-scan 1.1s ease-in-out infinite alternate" }} />}
      </div>
      <p className={cx("text-[12.5px] font-medium", signed ? "text-(--d-success-text)" : "text-(--d-muted)")}>{signed ? tr("signed") : tr("faceId")}</p>
    </div>
  );
}

export function PaySheet({ t, T, spec }: { t: number; T: PayTiming; spec: PaySpec }) {
  const tr = useT("demos.surfaces.pay");
  const L = spec.limit;
  const used = L.before + L.amount * ease(t, T.sheet + 600, T.sheet + 1600);
  // The receipt lands over the sheet (which stays underneath), so nothing behind it flashes through.
  const receipt = t >= T.receipt ? (
      <div key="rc" className="dm-card-in absolute inset-0 z-10 flex flex-col items-center justify-center bg-(--d-paper) px-5 text-center">
        <Check size={48} />
        <p className="mt-3 text-[13px] text-(--d-muted)">{spec.receipt.label}</p>
        <p className="text-[30px] font-semibold tracking-[-0.03em] tabular-nums">{spec.receipt.amount}</p>
        <dl className="mt-3 w-full max-w-[260px] divide-y divide-(--d-line) rounded-2xl bg-(--d-mist) px-3 text-start text-[12px]">
          {spec.receipt.rows.map(([k, v]) => <div key={k} className="flex justify-between py-1.5"><dt className="text-(--d-muted)">{k}</dt><dd className="font-medium tabular-nums">{v}</dd></div>)}
        </dl>
        <p className="mt-3 text-[11px] text-(--d-muted)">{spec.receipt.foot}</p>
      </div>
  ) : null;
  const pct = Math.min(100, (used / L.max) * 100);
  return (
    <>
    {receipt}
    <div className="flex h-full flex-col justify-end">
      <div className="dm-fade absolute inset-0 bg-[color-mix(in_oklab,var(--d-ink)_18%,transparent)]" />
      <div className="dm-sheet relative rounded-t-[26px] bg-(--d-paper) px-4 pb-4 pt-2 shadow-[0_-10px_40px_-10px_rgba(0,0,0,.25)] @3xl:pb-6">
        <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-(--d-line)" />
        <p className="hidden text-center text-[12px] font-medium text-(--d-muted) @3xl:block">{L.over ? tr("approveOver") : tr("approve")}</p>
        <div className="mt-2.5 flex items-center gap-2.5">
          <AppTile app={spec.app} size={34} />
          <div className="min-w-0 flex-1 leading-tight"><p className="text-[14px] font-semibold">{spec.question}</p><p className="truncate text-[11.5px] text-(--d-muted)">{spec.sub}</p></div>
        </div>
        <dl className="mt-3 divide-y divide-(--d-line) rounded-2xl bg-(--d-mist) px-3 text-[12.5px]">
          <div className="flex items-center justify-between py-2"><dt className="text-(--d-muted)">{tr("card")}</dt><dd className="flex items-center gap-1.5 font-medium"><span className="inline-block h-3 w-5 rounded-[3px] bg-[linear-gradient(135deg,#5b4ff5,#5ec8ff)]" />{spec.card ?? "Visa •• 4242"}</dd></div>
          <div className="py-2">
            <div className="flex items-center justify-between"><dt className="text-(--d-muted)">{L.label}</dt><dd className="font-medium tabular-nums">{tr("used", { used: used.toFixed(0), max: L.max })}</dd></div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-(--d-line)"><div className={cx("h-full rounded-full", L.over && used > L.max ? "bg-(--d-warn)" : "bg-(--d-ink)")} style={{ width: `${pct}%` }} /></div>
            <p className={cx("mt-1 text-[11px]", L.over ? "text-(--d-warn-text)" : "text-(--d-success-text)")}>{L.note}</p>
          </div>
        </dl>
        <div className="mt-2 flex h-[84px] items-center justify-center @3xl:mt-3 @3xl:h-[96px]">
          <div className="dm-stack w-full place-items-center">
            <div className={cx("grid w-full grid-cols-[1fr_2fr] gap-2", t >= T.scan && "is-gone")}>
              <ActButton t={t} tone="two" className="h-10 text-[13.5px]">{tr("notNow")}</ActButton>
              <ActButton t={t} at={T.press} className="h-10 text-[13.5px]">{spec.confirm ?? tr("pay", { amount: spec.receipt.amount.replace(/\.00$/, "") })}</ActButton>
            </div>
            <div className={cx(t < T.scan && "is-off")}><FaceScan t={t} signedAt={T.signed} /></div>
          </div>
        </div>
      </div>
    </div>
    </>
  );
}

/** Phone on the right with the approval sheet, three literal promises on the left (desktop); the sheet alone on narrow panes. */
export function PaySurface({ t, T, spec, behind, bullets }: { t: number; T: PayTiming; spec: PaySpec; behind: ReactNode; bullets: Array<[string, string]> }) {
  const sheet = t >= T.sheet;
  return (
    <div className="relative h-full">
      <div className="relative h-full overflow-hidden dm-surface bg-(--d-paper) @3xl:hidden">
        {behind}
        {sheet && <PaySheet t={t} T={T} spec={spec} />}
      </div>
      <div className="hidden h-full items-center justify-center gap-10 @3xl:flex">
        <ul className="flex w-[190px] flex-col gap-4 text-[13px] leading-snug">
          {bullets.map(([i, x], k) => (
            <li key={x} className={cx("flex gap-2.5 dm-t", t >= T.sheet + k * 300 ? "opacity-100" : "opacity-0")}>
              <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-(--d-paper) text-(--d-iris) shadow-[var(--d-raise)]"><Ico name={i} size={14} /></span>
              <span className="pt-1 text-(--d-muted)">{x}</span>
            </li>
          ))}
        </ul>
        <PhoneFrame className="h-full max-h-[500px]">
          <div className="relative h-full">{behind}{sheet && <PaySheet t={t} T={T} spec={spec} />}</div>
        </PhoneFrame>
      </div>
    </div>
  );
}

/* ---------- memory ---------- */

export type MemItem = { icon: string; k: string; v: string; litAt?: number; newAt?: number };

export function MemoryList({ t, items, title, foot = true }: { t: number; items: MemItem[]; title?: string; foot?: boolean }) {
  const tr = useT("demos.surfaces.memory");
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden dm-surface bg-(--d-paper)">
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
        <AppTile app="memory" size={22} />
        <p className="flex-1 truncate text-[13px] font-semibold">{title ?? tr("title")}</p>
      </div>
      <ul className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden p-2 @3xl:gap-2 @3xl:p-3">
        {items.map((m) => {
          if (m.newAt !== undefined && t < m.newAt) return null;
          const lit = (m.litAt !== undefined && t >= m.litAt) || m.newAt !== undefined;
          return (
            <li key={m.k + m.v} className={cx("flex items-center gap-2 rounded-xl px-2.5 py-2 dm-t @3xl:py-2.5", m.newAt !== undefined && "dm-land", lit ? "dm-sel bg-(--d-cloud)" : "bg-(--d-mist)")}>
              <Ico name={m.icon} size={15} className={cx("shrink-0 dm-t", lit ? "text-(--d-iris)" : "text-(--d-muted)")} />
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate text-[11px] text-(--d-muted) @3xl:text-[11.5px]">{m.k}{m.newAt !== undefined && <span className="text-(--d-iris)">{tr("savedNow")}</span>}</p>
                <p className="truncate text-[12px] font-semibold @3xl:text-[13px]">{m.v}</p>
              </div>
              <span className="hidden gap-1.5 text-(--d-muted) @3xl:flex"><Ico name="pen" size={13} /><Ico name="trash" size={13} /></span>
            </li>
          );
        })}
        {foot && <li className="mt-auto hidden px-1 pt-1 text-[11.5px] leading-snug text-(--d-muted) @3xl:block"><Ico name="eye" size={12} className="me-1 inline align-[-2px]" />{tr("foot")}</li>}
      </ul>
    </div>
  );
}

/* ---------- devices (phone + Mac stage) ---------- */

function FlowLine({ d, lit }: { d: string; lit: boolean }) {
  return (
    <>
      <path d={d} fill="none" stroke="var(--d-line)" strokeWidth="1.5" />
      <path d={d} fill="none" stroke="url(#dm-dev-g2)" strokeWidth="2.5" strokeLinecap="round" className={cx("dm-line-flow dm-t", lit ? "opacity-100" : "opacity-0")} />
    </>
  );
}

/** Phone left, Mac right; `links` lights the paths between them. Scaled to fit its pane. */
export function DeviceSurface({ t, phone, mac, links, macLabel }: {
  t: number; phone: (t: number) => ReactNode; mac: (t: number) => ReactNode; links: (t: number) => { up?: boolean; mac?: boolean; back?: boolean }; macLabel?: string;
}) {
  const tr = useT("demos.surfaces");
  const L = links(t);
  return (
    <div className="h-full overflow-hidden dm-surface bg-(--d-paper)">
      <Fit w={660} h={430}>
        <div className="relative h-[430px] w-[660px]">
          <svg className="absolute inset-0" width="660" height="430" aria-hidden>
            <defs><linearGradient id="dm-dev-g2" x1="0" x2="1"><stop offset="0" stopColor="#8b7cff" /><stop offset=".4" stopColor="#5ec8ff" /><stop offset=".75" stopColor="#5fe3b0" /><stop offset="1" stopColor="#ffb38a" /></linearGradient></defs>
            {/* Phone and Mac talk directly: one arc over the top for the request, one short link back for the result. No hub. */}
            <FlowLine d="M 120 92 C 160 22, 430 22, 470 96" lit={!!L.up || !!L.mac} />
            <FlowLine d="M 262 230 C 244 224, 214 224, 196 230" lit={!!L.back} />
          </svg>
          <div className="absolute left-[44px] top-[96px]"><PhoneFrame width={152}><div className="relative h-full px-3 pt-2 text-[11px]">{phone(t)}</div></PhoneFrame></div>
          <div className="absolute left-[262px] top-[100px]">
            <div className="h-[244px] w-[372px] rounded-[14px] border-[7px] border-[#1c1c24] bg-(--d-paper) shadow-[0_24px_50px_-26px_rgba(20,15,60,.5)]">
              <div className="relative h-full overflow-hidden rounded-[7px] bg-(--d-mist)">{mac(t)}</div>
            </div>
            <div className="-mx-[17px] h-[12px] w-[406px] rounded-b-[12px] bg-[linear-gradient(#d7d7de,#a9a9b3)] shadow-[0_10px_20px_-10px_rgba(0,0,0,.4)]" />
            <p className="mt-2 text-center text-[11px] text-(--d-muted)">{macLabel ?? tr("yourMac")}</p>
          </div>
        </div>
      </Fit>
    </div>
  );
}

/** The phone's listening screen for a spoken request. */
export function PhoneVoice({ t, prompt, typeAt, cps, sentAt }: { t: number; prompt: string; typeAt: number; cps: number; sentAt: number }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 pb-6 text-center">
      <p className="text-[12px] font-semibold">Hey Vixi</p>
      <Wave bars={7} h={20} className={cx("text-(--d-iris) dm-t", t >= typeAt && t < sentAt ? "opacity-100" : "opacity-30")} />
      <p className="min-h-[56px] text-[11px] leading-[15px] text-(--d-muted)">{typed(prompt, t, typeAt, cps).replace(/^Hey Vixi, /, "")}</p>
    </div>
  );
}

/* ---------- ideas ---------- */

export type Idea = { icon: string; tone: string; title: string; body: string; cta: string };

export function IdeaTile({ idea, t, pressAt, workingAt, compact }: { idea: Idea; t: number; pressAt?: number; workingAt?: number; compact?: boolean }) {
  const tr = useT("demos.surfaces.ideas");
  const working = workingAt !== undefined && t >= workingAt;
  return (
    <div className={cx("flex gap-3 rounded-[16px] border bg-(--d-paper) dm-t", compact ? "items-center p-2.5" : "h-full flex-col p-3.5 @3xl:p-4", working ? "dm-sel border-transparent" : "border-(--d-line)")}>
      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px]" style={{ color: idea.tone, background: `color-mix(in oklab, ${idea.tone} 13%, transparent)` }}><Ico name={idea.icon} size={17} /></span>
      <div className="min-w-0 flex-1 leading-tight">
        <p className={cx("text-[13px] font-semibold", compact && "truncate")}>{idea.title}</p>
        <p className={cx("mt-0.5 text-[12px] text-(--d-muted)", compact && "truncate")}>{idea.body}</p>
      </div>
      <div className={cx(!compact && "mt-auto")}>
        {working ? <Chip tone="iris" className="dm-pop"><Ico name="check" size={10} stroke={2.6} />{tr("onIt")}</Chip> : (
          <ActButton t={t} at={pressAt} tone="two" className="h-7 px-3 text-[12px]">{idea.cta}</ActButton>
        )}
      </div>
    </div>
  );
}

export function IdeasSurface({ t, sub, date, ideas, at, pressIdx = 0, pressAt, workingAt }: { t: number; sub: string; date: string; ideas: Idea[]; at: number; pressIdx?: number; pressAt?: number; workingAt?: number }) {
  const tr = useT("demos.surfaces.ideas");
  return (
    <div className="flex h-full flex-col overflow-hidden dm-surface bg-(--d-cloud)">
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) bg-(--d-paper) px-3.5">
        <AppTile app="ideas" size={22} />
        <p className="flex-1 truncate text-[13px] font-semibold">{tr("title")} <span className="font-normal text-(--d-muted)">· {sub}</span></p>
        <span className="text-[11.5px] text-(--d-muted)">{date}</span>
      </div>
      <div className={cx("grid min-h-0 flex-1 grid-cols-1 content-start gap-2 overflow-hidden p-2.5 @3xl:gap-3 @3xl:p-4", ideas.length > 3 ? "@3xl:grid-cols-2 @3xl:grid-rows-2 @3xl:content-stretch" : "@3xl:grid-cols-1")}>
        {ideas.map((idea, i) => (
          <div key={idea.title} className={cx("dm-t", t >= at + i * 260 ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0")}>
            <div className="h-full @3xl:hidden"><IdeaTile idea={idea} t={t} pressAt={i === pressIdx ? pressAt : undefined} workingAt={i === pressIdx ? workingAt : undefined} compact /></div>
            <div className="hidden h-full @3xl:block"><IdeaTile idea={idea} t={t} pressAt={i === pressIdx ? pressAt : undefined} workingAt={i === pressIdx ? workingAt : undefined} compact={ideas.length <= 3} /></div>
          </div>
        ))}
      </div>
    </div>
  );
}

export { prog };
