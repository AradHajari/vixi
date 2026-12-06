import type { ReactNode } from "react";
import { TavixMark } from "@vixi/ui/components/brand/logo";
import { cx } from "@vixi/ui/lib/cx";
import type { Translator } from "@vixi/ui/lib/i18n/format";

/* Still product mocks for /teams (server-rendered, no motion). The live demos are in demo-*.tsx. */

const S = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** 24 px line glyphs used across the page. */
export const GLYPH = {
  check: <path {...S} d="m5 12.5 4.2 4.2L19 7" />,
  x: <path {...S} d="M7 7l10 10M17 7 7 17" />,
  key: <><circle {...S} cx="8" cy="12" r="3.6" /><path {...S} d="M11.6 12H20.5M17.5 12v3M20.5 12v2.4" /></>,
  share: <><circle {...S} cx="7" cy="12" r="2.4" /><circle {...S} cx="17" cy="6.5" r="2.4" /><circle {...S} cx="17" cy="17.5" r="2.4" /><path {...S} d="m9.1 10.9 5.8-3.2M9.1 13.1l5.8 3.2" /></>,
  lock: <><rect {...S} x="5" y="10.5" width="14" height="10" rx="2.2" /><path {...S} d="M8 10.5V7.6a4 4 0 0 1 8 0v2.9" /></>,
  mail: <><rect {...S} x="3.5" y="5.5" width="17" height="13" rx="2.4" /><path {...S} d="m4.5 7.5 7.5 5.5 7.5-5.5" /></>,
  send: <path {...S} d="M4 12 20 4l-5 16-3.5-6.5zM11.5 13.5 20 4" />,
  search: <><circle {...S} cx="10.5" cy="10.5" r="6" /><path {...S} d="m15 15 5 5" /></>,
  shield: <path {...S} d="M12 3.2 19 6v5.2c0 4.4-3 8.3-7 9.6-4-1.3-7-5.2-7-9.6V6zM9 12l2.2 2.2L15.2 10" />,
  user: <><circle {...S} cx="12" cy="8" r="3.8" /><path {...S} d="M5 20c.8-3.6 3.6-5.6 7-5.6s6.2 2 7 5.6" /></>,
  tag: <><path {...S} d="M3.5 12V4.5H11l9 9-7.5 7.5z" /><circle cx="7.5" cy="8.5" r="1.2" fill="currentColor" /></>,
  doc: <><path {...S} d="M6.5 3.5h7l4 4v13h-11z" /><path {...S} d="M13.5 3.5v4h4M9 12.5h6M9 16h6" /></>,
  bubble: <path {...S} d="M5 18.5l1.2-3.4A7.5 7.5 0 1 1 9 18.1z" />,
  receipt: <path {...S} d="M6 3.5h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4zM9 8.5h6M9 12h6M9 15.5h3.5" />,
  calendar: <><rect {...S} x="3.5" y="5" width="17" height="15" rx="2.4" /><path {...S} d="M3.5 9.5h17M8 3v4M16 3v4" /></>,
  bell: <path {...S} d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5zM10 20.5h4" />,
  key2: <><rect {...S} x="4" y="10" width="16" height="10" rx="2.2" /><path {...S} d="M8 10V7.5a4 4 0 0 1 8 0" /><circle cx="12" cy="15" r="1.4" fill="currentColor" /></>,
  arrow: <path {...S} d="M5 12h14M13 6l6 6-6 6" />,
  bookmark: <path {...S} d="M7 3.8h10v16.4l-5-3.6-5 3.6z" />,
} satisfies Record<string, ReactNode>;

export function Glyph({ name, className }: { name: keyof typeof GLYPH; className?: string }) {
  return <svg viewBox="0 0 24 24" className={cx("size-5", className)} aria-hidden focusable="false">{GLYPH[name]}</svg>;
}

/** A floating product sheet (hairline + soft shadow), the same as /security's mocks. */
export function Sheet({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("rounded-[28px] border border-line bg-paper shadow-[var(--shadow)]", className)}>{children}</div>;
}

/* ---------- two-key sharing ---------- */

/** Which keys open for each doc (copy: teams.twoKey.docs). */
const KEYS: Array<[boolean, boolean]> = [[true, true], [true, true], [true, false], [false, false]];

function KeyMark({ on, label }: { on: boolean; label: string }) {
  // label: "Can open it: Yes"
  return (
    <span className={cx("inline-flex size-7 items-center justify-center rounded-full", on ? "bg-mist text-ink" : "text-faint")} role="img" aria-label={label}>
      <Glyph name={on ? "check" : "x"} className="size-4" />
    </span>
  );
}

export function TwoKeyVisual({ t }: { t: Translator }) {
  const docs = t.raw<Array<{ name: string; where: string }>>("docs");
  return (
    <figure>
      <Sheet className="overflow-hidden">
        <div className="flex items-center gap-3 border-b border-line px-5 py-4 sm:px-6">
          <span className="inline-flex size-8 items-center justify-center rounded-full bg-mist text-ink"><Glyph name="user" className="size-4" /></span>
          <p className="text-[14.5px] font-semibold tracking-[-0.01em] text-ink">{t("asker")}</p>
        </div>
        <table className="w-full table-fixed text-[14px]">
          <thead>
            <tr className="text-[12px] text-muted">
              <th scope="col" className="px-5 pb-2 pt-4 text-start font-medium sm:px-6"><span className="sr-only">{t("docCol")}</span></th>
              <th scope="col" className="w-[72px] px-1 pb-2 pt-4 text-center font-medium leading-tight sm:w-[104px]"><Glyph name="key" className="mx-auto mb-1 size-4" />{t("keyOpen")}</th>
              <th scope="col" className="w-[72px] px-1 pb-2 pt-4 text-center font-medium leading-tight sm:w-[104px]"><Glyph name="share" className="mx-auto mb-1 size-4" />{t("keyShared")}</th>
              <th scope="col" className="hidden w-[150px] px-5 pb-2 pt-4 text-end font-medium sm:table-cell"><span className="sr-only">{t("used")}</span></th>
            </tr>
          </thead>
          <tbody>
            {docs.map((d, i) => {
              const [open, shared] = KEYS[i] ?? [false, false];
              const used = open && shared;
              const trap = open && !shared;
              return (
                <tr key={d.name} className={cx("border-t border-line", trap && "bg-mist/70")}>
                  <td className="px-5 py-3.5 sm:px-6">
                    <p className={cx("truncate font-medium", used ? "text-ink" : "text-muted")}>{d.name}</p>
                    <p className="truncate text-[12.5px] text-muted">{d.where}</p>
                  </td>
                  <td className="text-center"><KeyMark on={open} label={`${t("keyOpen")}: ${open ? t("yes") : t("no")}`} /></td>
                  <td className="text-center"><KeyMark on={shared} label={`${t("keyShared")}: ${shared ? t("yes") : t("no")}`} /></td>
                  <td className="hidden whitespace-nowrap px-5 text-end text-[13px] sm:table-cell">
                    {used ? <span className="font-medium text-success-text">{t("used")}</span> : <span className="text-muted">{t("notUsed")}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Sheet>
      <figcaption className="mt-4 px-1 text-[14px] leading-relaxed text-muted">{t("note")}</figcaption>
    </figure>
  );
}

/* ---------- AI teammate card ---------- */

export function TeammateCard({ t }: { t: Translator }) {
  const stages = t.raw<string[]>("stages");
  const stats = t.raw<Array<{ label: string; value: string }>>("stats");
  const rows: Array<[string, string]> = [[t("owner"), t("ownerName")], [t("mailbox"), t("mailboxValue")], [t("budget"), t("budgetValue")]];
  return (
    <Sheet className="p-5 sm:p-7">
      <div className="flex items-center gap-3.5">
        <span aria-hidden className="inline-flex size-12 items-center justify-center rounded-full bg-[linear-gradient(140deg,#b3a6ff,#7b6cf2)] font-display text-[19px] font-semibold text-white">P</span>
        <div className="leading-tight">
          <p className="font-display text-[21px] font-semibold tracking-[-0.02em] text-ink">{t("name")}</p>
          <p className="text-[14px] text-muted">{t("role")}</p>
        </div>
      </div>
      <dl className="mt-5 divide-y divide-line border-y border-line text-[14px]">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-center justify-between gap-4 py-2.5">
            <dt className="text-muted">{k}</dt>
            <dd className="truncate font-medium text-ink" dir={v.includes("@") ? "ltr" : undefined}>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-5 text-[12.5px] font-medium text-muted">{t("stagesLabel")}</p>
      <ol className="mt-2 grid grid-cols-3 gap-1.5">
        {stages.map((s, i) => (
          <li key={s} className="min-w-0">
            <span className={cx("block h-1.5 rounded-full", i <= 1 ? "bg-ink" : "bg-line")} />
            <span className={cx("mt-1.5 block truncate text-[12.5px]", i === 1 ? "font-semibold text-ink" : "text-muted")}>{s}</span>
          </li>
        ))}
      </ol>
      <dl className="mt-6 grid grid-cols-2 gap-2.5">
        {stats.map((s) => (
          <div key={s.label} className="rounded-2xl bg-mist px-4 py-3">
            <dt className="text-[12.5px] text-muted">{s.label}</dt>
            <dd className="mt-0.5 font-display text-[24px] font-semibold tracking-[-0.03em] text-ink tabular-nums">{s.value}</dd>
          </div>
        ))}
      </dl>
    </Sheet>
  );
}

/* ---------- approvals ---------- */

export function ApprovalsVisual({ t }: { t: Translator }) {
  const factors = t.raw<string[]>("smart.factors");
  const steps: Array<[keyof typeof GLYPH, string, boolean]> = [["mail", t("taint.step1"), false], ["send", t("taint.step2"), false], ["lock", t("taint.step3"), true]];
  return (
    <div className="grid gap-4">
      <Sheet className="p-5 sm:p-6">
        <p className="text-[12.5px] font-medium text-muted">{t("smart.title")}</p>
        <p className="mt-2 text-[16px] font-semibold leading-snug tracking-[-0.01em] text-ink">{t("smart.action")}</p>
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {factors.map((f) => <li key={f} className="rounded-full bg-mist px-2.5 py-1 text-[12.5px] font-medium text-ink">{f}</li>)}
        </ul>
        <p className="mt-4 flex items-center gap-2 border-t border-line pt-4 text-[14px] font-medium text-ink"><Glyph name="lock" className="size-4 text-accent-strong" />{t("smart.result")}</p>
      </Sheet>
      <Sheet className="p-5 sm:p-6">
        <p className="text-[12.5px] font-medium text-muted">{t("taint.title")}</p>
        <ol className="mt-3 space-y-0">
          {steps.map(([g, label, hot], i) => (
            <li key={label} className="flex gap-3">
              <div className="flex flex-col items-center">
                <span className={cx("inline-flex size-8 shrink-0 items-center justify-center rounded-full", hot ? "bg-[var(--accent-soft)] text-accent-strong" : "bg-mist text-ink")}><Glyph name={g} className="size-4" /></span>
                {i < steps.length - 1 && <span aria-hidden className="h-4 w-px bg-line" />}
              </div>
              <p className={cx("pt-1.5 text-[14.5px]", hot ? "font-semibold text-ink" : "text-ink")}>{label}</p>
            </li>
          ))}
        </ol>
      </Sheet>
    </div>
  );
}

/* ---------- bring your own AI (MCP) ---------- */

const CLIENTS = ["ChatGPT", "Claude", "Copilot", "Cursor"];

export function McpVisual({ t }: { t: Translator }) {
  return (
    <figure className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1.25fr)] items-center gap-3 sm:gap-5">
      <ul className="space-y-2">
        {CLIENTS.map((c) => (
          <li key={c} className="rounded-full bg-paper px-4 py-2.5 text-center text-[14px] font-medium text-ink ring-1 ring-line">{c}</li>
        ))}
      </ul>
      <Glyph name="arrow" className="size-5 text-muted rtl:-scale-x-100" />
      <Sheet className="p-5 sm:p-6">
        <span className="inline-flex size-10 items-center justify-center rounded-[12px] bg-ink text-paper [--logo-ink:currentColor]"><TavixMark size={18} /></span>
        <p className="mt-4 text-[16px] font-semibold leading-snug tracking-[-0.01em] text-ink">{t("server")}</p>
        <p className="mt-1 text-[13.5px] text-muted">{t("rule")}</p>
        <p className="mt-4 inline-flex rounded-full bg-mist px-2.5 py-1 text-[12px] font-medium text-muted">{t("plan")}</p>
      </Sheet>
    </figure>
  );
}

/* ---------- ROI dashboard preview ---------- */

/** Hours saved per team (copy: teams.roi.teams). One series, one hue, values labelled in text. */
const HOURS = [104, 86, 71, 51];

export function RoiPreview({ t }: { t: Translator }) {
  const stats = t.raw<Array<{ label: string; value: string; note: string }>>("stats");
  const teams = t.raw<Array<{ name: string }>>("teams");
  const max = Math.max(...HOURS);
  return (
    <Sheet className="overflow-hidden">
      <div className="flex items-center gap-2 border-b border-line bg-cloud px-5 py-3 text-[13px] font-medium text-muted sm:px-6">
        <span className="inline-flex size-5 items-center justify-center rounded-[6px] bg-ink text-paper [--logo-ink:currentColor]"><TavixMark size={10} /></span>
        {t("window")}
      </div>
      <div className="p-5 sm:p-7">
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {stats.map((s) => (
            <div key={s.label} className="rounded-2xl bg-mist px-4 py-4">
              <dt className="text-[13px] text-muted">{s.label}</dt>
              <dd className="mt-1 font-display text-[clamp(26px,2.6vw,34px)] font-semibold leading-none tracking-[-0.035em] text-ink tabular-nums">{s.value}</dd>
              <dd className="mt-2 text-[12.5px] text-muted">{s.note}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-7 text-[13px] font-medium text-ink">{t("byTeam")}</p>
        <ul className="mt-3 space-y-2.5">
          {teams.map((tm, i) => (
            <li key={tm.name} className="grid grid-cols-[96px_minmax(0,1fr)_52px] items-center gap-3 text-[13px] sm:grid-cols-[120px_minmax(0,1fr)_56px]">
              <span className="truncate text-muted">{tm.name}</span>
              <span className="h-2 overflow-hidden rounded-full bg-mist"><span className="block h-full rounded-full bg-ink/75" style={{ width: `${(HOURS[i] / max) * 100}%` }} /></span>
              <span className="text-end font-medium text-ink tabular-nums">{t("hours", { count: HOURS[i] })}</span>
            </li>
          ))}
        </ul>
      </div>
    </Sheet>
  );
}
