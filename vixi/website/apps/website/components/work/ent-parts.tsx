import type { ReactNode } from "react";
import { Checks } from "@/components/pages/feature-row";
import { Glyph, Sheet } from "@/components/work/visuals";
import { cx } from "@vixi/ui/lib/cx";
import type { Translator } from "@vixi/ui/lib/i18n/format";

/* Page structure for /enterprise: the detail sections, their worked examples and three small illustrations. Server-only. */

export type Step = { text: string; mem?: boolean };

/**
 * One worked example: a plain request, the steps Vixi took (the one marked `mem` is what it remembered), an optional
 * approval and the finished result. `t` is the namespace `teams.ent`; `base` is the section's key prefix.
 */
export function Example({ t, base }: { t: Translator; base: string }) {
  const steps = t.raw<Step[]>(`${base}.steps`);
  const approval = t.has(`${base}.approval`) ? t(`${base}.approval`) : null;
  return (
    <Sheet className="p-5 sm:p-6">
      <p className="text-[12.5px] font-medium text-muted">{t("ex.try")}</p>
      <p className="mt-2 rounded-2xl bg-mist px-4 py-3 text-[16px] font-medium leading-snug tracking-[-0.01em] text-ink">{t(`${base}.ask`)}</p>
      <ol className="mt-4 space-y-2.5">
        {steps.map((s) => (
          <li key={s.text} className="flex items-start gap-3 text-[14.5px] leading-snug">
            <span aria-hidden className={cx("mt-px inline-flex size-6 shrink-0 items-center justify-center rounded-full", s.mem ? "bg-[var(--accent-soft)] text-accent-strong" : "bg-mist text-ink")}>
              <Glyph name={s.mem ? "bookmark" : "check"} className="size-3.5" />
            </span>
            <span className={cx("pt-0.5", s.mem ? "font-semibold text-ink" : "text-ink")}>
              {s.text}
              {s.mem && <span className="sr-only"> ({t("ex.memory")})</span>}
            </span>
          </li>
        ))}
      </ol>
      {approval && (
        <p className="mt-4 flex items-start gap-2.5 rounded-2xl bg-[var(--accent-soft)] px-4 py-3 text-[14.5px] font-medium leading-snug text-accent-strong">
          <Glyph name="lock" className="mt-px size-4 shrink-0" />
          <span><span className="sr-only">{t("ex.approval")}: </span>{approval}</span>
        </p>
      )}
      <p className="mt-4 flex items-start gap-2.5 border-t border-line pt-4 text-[14.5px] font-semibold leading-snug text-ink">
        <Glyph name="check" className="mt-px size-4 shrink-0 text-success-text" />
        <span><span className="sr-only">{t("ex.done")}: </span>{t(`${base}.result`)}</span>
      </p>
    </Sheet>
  );
}

/**
 * The body of one feature tab: outcome headline, what it is, how it helps, three bullets, an illustration and a worked example.
 * `feat` is the copy namespace (`teams.ent.feat.<name>`); `base` is the example's prefix in `teams.ent`.
 */
export function FeaturePanel({ t, feat, base, visual }: { t: Translator; feat: string; base: string; visual?: ReactNode }) {
  return (
    <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-14">
      <div className="max-w-[540px]">
        <h3 className="font-display text-[clamp(26px,3vw,36px)] font-semibold leading-[1.1] tracking-[-0.028em] text-ink [text-wrap:balance]">{t(`feat.${feat}.title`)}</h3>
        <dl className="mt-5 space-y-4">
          <div>
            <dt className="text-[12.5px] font-semibold uppercase tracking-[0.08em] text-muted">{t("feat.what")}</dt>
            <dd className="mt-1 text-[17px] font-medium leading-snug tracking-[-0.012em] text-ink">{t(`feat.${feat}.what`)}</dd>
          </div>
          <div>
            <dt className="text-[12.5px] font-semibold uppercase tracking-[0.08em] text-muted">{t("feat.how")}</dt>
            <dd className="mt-1 text-[15.5px] leading-relaxed text-muted">{t(`feat.${feat}.how`)}</dd>
          </div>
        </dl>
        <Checks className="mt-5" items={t.raw<string[]>(`feat.${feat}.bullets`)} />
      </div>
      <div className="min-w-0 space-y-4">
        {visual}
        <Example t={t} base={base} />
      </div>
    </div>
  );
}

/* ---------- organization ---------- */

export function OrgVisual({ t }: { t: Translator }) {
  const rows = t.raw<Array<{ name: string; meta: string }>>("visual.rows");
  return (
    <Sheet className="overflow-hidden">
      <div className="flex items-center gap-3 border-b border-line px-5 py-4 sm:px-6">
        <span aria-hidden className="inline-flex size-8 items-center justify-center rounded-[10px] bg-ink font-display text-[15px] font-semibold text-paper">{t("visual.company").slice(0, 1)}</span>
        <p className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{t("visual.company")}</p>
      </div>
      <ul className="divide-y divide-line">
        {rows.map((r, i) => (
          <li key={r.name} className="flex items-center gap-3 px-5 py-3 sm:px-6">
            <span aria-hidden className={cx("inline-flex size-8 items-center justify-center rounded-full text-[13px] font-semibold", i === rows.length - 1 ? "text-muted ring-1 ring-inset ring-line" : "bg-mist text-ink")}>{r.name.slice(0, 1)}</span>
            <div className="min-w-0 leading-tight">
              <p className="truncate text-[14.5px] font-medium text-ink">{r.name}</p>
              <p className="truncate text-[12.5px] text-muted">{r.meta}</p>
            </div>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-1.5 border-t border-line bg-cloud px-5 py-3.5 sm:px-6">
        {([["key", t("visual.sso")], ["share", t("visual.scim")], ["user", t("visual.leave")]] as const).map(([g, label]) => (
          <span key={label} className="inline-flex items-center gap-1.5 rounded-full bg-paper px-2.5 py-1 text-[12.5px] font-medium text-ink ring-1 ring-inset ring-line">
            <Glyph name={g} className="size-3.5 shrink-0" />{label}
          </span>
        ))}
      </div>
    </Sheet>
  );
}

/* ---------- teammate lifecycle: shadow, supervised, trusted ---------- */

export function LifecycleVisual({ t }: { t: Translator }) {
  const stages = t.raw<Array<{ name: string; can: string; you: string }>>("stages");
  return (
    <Sheet className="p-5 sm:p-6">
      <div className="flex items-center gap-3.5">
        <span aria-hidden className="inline-flex size-11 items-center justify-center rounded-full bg-[linear-gradient(140deg,#b3a6ff,#7b6cf2)] font-display text-[18px] font-semibold text-white">{t("name").slice(0, 1)}</span>
        <div className="leading-tight">
          <p className="font-display text-[19px] font-semibold tracking-[-0.02em] text-ink">{t("name")}</p>
          <p className="text-[13.5px] text-muted">{t("role")}</p>
        </div>
      </div>
      <p className="mt-5 text-[12.5px] font-medium text-muted">{t("title")}</p>
      <ol className="mt-3 grid gap-2 sm:grid-cols-3">
        {stages.map((s, i) => (
          <li key={s.name} className={cx("relative rounded-2xl p-3.5", i === 0 ? "bg-mist ring-1 ring-inset ring-ink/15" : "bg-mist")}>
            <span aria-hidden className="mb-2.5 flex items-center gap-1.5">
              {stages.map((_, j) => <span key={j} className={cx("h-1.5 flex-1 rounded-full", j <= i ? "bg-ink" : "bg-line")} />)}
            </span>
            <p className="text-[14.5px] font-semibold text-ink">{s.name}</p>
            <p className="mt-1 text-[13px] leading-snug text-ink">{s.can}</p>
            <p className="mt-1.5 text-[12.5px] leading-snug text-muted">{s.you}</p>
          </li>
        ))}
      </ol>
      <p className="mt-4 flex items-center gap-2 border-t border-line pt-4 text-[13.5px] text-muted">
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-ink px-2.5 py-1 text-[12px] font-medium text-paper"><Glyph name="arrow" className="size-3 rtl:-scale-x-100" />{t("promote")}</span>
        {t("note")}
      </p>
    </Sheet>
  );
}

/* ---------- workflow: trigger, steps, a pause for approval ---------- */

export function FlowVisual({ t }: { t: Translator }) {
  const triggers = t.raw<string[]>("visual.triggers");
  const steps = t.raw<string[]>("visual.steps");
  const pauseAt = 3;
  return (
    <Sheet className="p-5 sm:p-6">
      <p className="text-[12.5px] font-medium text-muted">{t("visual.start")}</p>
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {triggers.map((x) => <li key={x} className="rounded-full bg-mist px-2.5 py-1 text-[12.5px] font-medium text-ink">{x}</li>)}
      </ul>
      <ol className="mt-4">
        {steps.map((s, i) => {
          const pause = i === pauseAt;
          return (
            <li key={s} className="flex gap-3">
              <div className="flex flex-col items-center">
                <span aria-hidden className={cx("inline-flex size-7 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold", pause ? "bg-[var(--accent-soft)] text-accent-strong" : "bg-mist text-ink")}>
                  {pause ? <Glyph name="lock" className="size-3.5" /> : i + 1}
                </span>
                {i < steps.length - 1 && <span aria-hidden className="h-3.5 w-px bg-line" />}
              </div>
              <p className={cx("pt-1 text-[14.5px]", pause ? "font-semibold text-ink" : "text-ink")}>
                {s}
                {pause && <span className="ms-2 text-[12.5px] font-medium text-accent-strong">{t("visual.paused")}</span>}
              </p>
            </li>
          );
        })}
      </ol>
      <p className="mt-4 flex flex-wrap gap-1.5 border-t border-line pt-4">
        {[t("visual.dry"), t("visual.once")].map((x) => <span key={x} className="rounded-full bg-mist px-2.5 py-1 text-[12.5px] font-medium text-muted">{x}</span>)}
      </p>
    </Sheet>
  );
}
