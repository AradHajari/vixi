import type { CSSProperties, ReactNode } from "react";

import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import type { Translator } from "../../ui/i18n/format";
import { cx } from "../../ui/cx";
import { Ico, type IconName } from "../demos/icons";
import { Section } from "../marketing";

/** One staggered part of a card's result: it rises in after the surface lands. */
function Step({ i, className, children }: { i: number; className?: string; children: ReactNode }) {
  return (
    <div className={cx("ev-step", className)} style={{ "--i": i } as CSSProperties}>
      {children}
    </div>
  );
}

function Check() {
  return (
    <svg
      viewBox="0 0 16 16"
      className="ev-check size-[18px] shrink-0 text-success"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="m3.5 8.4 2.9 2.9 6.1-6.6" pathLength={1} />
    </svg>
  );
}

function Row({ i, icon, children }: { i: number; icon: IconName; children: ReactNode }) {
  return (
    <Step i={i} className="flex items-center gap-2.5 text-[13px]">
      <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-mist text-ink">
        <Ico name={icon} size={14} />
      </span>
      <span className="min-w-0 flex-1 text-balance leading-[17px] text-ink">{children}</span>
    </Step>
  );
}

function Title({ i, children, sub }: { i: number; children: ReactNode; sub?: ReactNode }) {
  return (
    <Step i={i}>
      <span className="block text-[15px] font-semibold leading-snug tracking-[-0.01em] text-ink">
        {children}
      </span>
      {sub && <span className="mt-0.5 block text-[12px] text-muted">{sub}</span>}
    </Step>
  );
}

type Result = (props: { t: Translator }) => ReactNode;

const CodeCompare: Result = ({ t }) => (
  <div className="space-y-2.5">
    {[
      { name: "Claude Code", tests: t("claudeTests"), diff: "+12 −3", best: true },
      { name: "Codex", tests: t("codexTests"), diff: "+48 −9", best: false },
    ].map((take, i) => (
      <Step
        key={take.name}
        i={i}
        className={cx("rounded-xl px-3 py-2.5 text-[13px]", take.best && "ev-inset bg-mist")}
      >
        <p className="flex items-center justify-between gap-2">
          <span className="font-semibold text-ink">{take.name}</span>
          {take.best && (
            <span className="ev-inset rounded-full bg-paper px-2 py-0.5 text-[11px] font-semibold text-success-text">
              {t("best")}
            </span>
          )}
        </p>
        <p className="mt-0.5 flex justify-between gap-2 text-[12px] text-muted">
          <span>{take.tests}</span>
          <span className="shrink-0 font-medium tabular-nums">{take.diff}</span>
        </p>
      </Step>
    ))}
    <Step i={2} className="flex items-center gap-2 px-1 pt-1 text-[13px] text-ink">
      <Ico name="pr" size={15} className="shrink-0" />
      <span className="min-w-0 text-balance leading-[17px]">{t("pr")}</span>
    </Step>
  </div>
);

const MemoryUsed: Result = ({ t }) => (
  <>
    <Step i={0} className="text-[12px] text-muted">
      {t("told")}
    </Step>
    <Step
      i={1}
      className="mt-2 w-fit max-w-full rounded-2xl rounded-bl-md bg-ink px-3 py-2 text-[13px] leading-[18px] text-paper"
    >
      {t("fact")}
    </Step>
    <div className="mt-3.5 space-y-2">
      <Row i={2} icon="bulb">
        {t("f1")}
      </Row>
      <Row i={3} icon="bulb">
        {t("f2")}
      </Row>
    </div>
  </>
);

const ChromeReport: Result = ({ t }) => (
  <>
    <Step i={0} className="ev-inset overflow-hidden rounded-xl">
      <div className="flex items-center gap-2 bg-mist px-3 py-2 text-[12px] font-medium text-ink">
        <Ico name="globe" size={13} className="shrink-0" />
        <span className="truncate">{t("tab")}</span>
      </div>
      <div className="flex h-[62px] items-end gap-1.5 px-3 pb-2.5 pt-3" aria-hidden>
        {[34, 52, 44, 68, 58, 82, 100].map((height, i) => (
          <span
            key={height}
            className="ev-grow !origin-bottom flex-1 rounded-[4px] bg-[color-mix(in_oklab,var(--iris)_26%,transparent)]"
            style={{ height: `${height}%`, "--i": i } as CSSProperties}
          />
        ))}
      </div>
    </Step>
    <div className="mt-3 space-y-2">
      <Row i={2} icon="calendar">
        {t("step1")}
      </Row>
      <Row i={3} icon="file">
        {t("step2")}
      </Row>
    </div>
  </>
);

const ComputerExport: Result = ({ t }) => (
  <>
    <Step i={0} className="grid grid-cols-6 gap-1.5" aria-hidden>
      {Array.from({ length: 12 }, (_, i) => (
        <span
          key={i}
          className="aspect-square rounded-[7px]"
          style={{
            background: `linear-gradient(${120 + i * 17}deg, color-mix(in oklab, var(--p-violet) ${20 + ((i * 13) % 40)}%, var(--mist)), color-mix(in oklab, var(--p-sky) ${15 + ((i * 19) % 45)}%, var(--mist)))`,
          }}
        />
      ))}
    </Step>
    <Step i={1} className="mt-3.5">
      <div className="flex justify-between gap-3 text-[12px]">
        <span className="font-medium text-ink">{t("app")}</span>
        <span className="shrink-0 text-muted">{t("progress")}</span>
      </div>
      <div className="mt-2 h-1.5 rounded-full bg-success" />
    </Step>
    <Step i={2} className="mt-3 text-[12px] leading-[17px] text-muted">
      {t("you")}
    </Step>
  </>
);

const PhoneToMac: Result = ({ t }) => (
  <div className="space-y-2.5">
    <Step
      i={0}
      className="ml-auto w-fit max-w-[88%] rounded-2xl rounded-br-md bg-ink px-3 py-1.5 text-[13px] text-paper"
    >
      {t("ask")}
    </Step>
    <Step i={1} className="ev-inset flex items-center gap-2.5 rounded-xl bg-mist px-3 py-2.5">
      <Ico name="laptop" size={18} className="shrink-0 text-ink" />
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-medium text-ink">{t("machine")}</span>
        <span className="block truncate font-mono text-[11.5px] text-muted">pnpm test</span>
      </span>
    </Step>
    <Row i={2} icon="check">
      {t("result")}
    </Row>
  </div>
);

const Handoff: Result = ({ t }) => (
  <>
    <div className="flex items-center gap-3">
      {["Claude Code", "Codex"].map((name, i) => (
        <Step
          key={name}
          i={i * 2}
          className={cx(
            "flex-1 rounded-xl px-3 py-3 text-center text-[13px] font-semibold",
            i === 0 ? "ev-inset text-muted" : "ev-inset order-3 bg-mist text-ink",
          )}
        >
          {name}
        </Step>
      ))}
      <Step i={1} className="order-2 shrink-0 text-ink">
        <Ico name="arrow" size={18} />
      </Step>
    </div>
    <div className="mt-3.5 space-y-2">
      <Row i={3} icon="clock">
        {t("limit")}
      </Row>
      <Row i={4} icon="bubble">
        {t("sent")}
      </Row>
    </div>
  </>
);

const WEEK = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const WORKDAYS = new Set(WEEK.slice(0, 5));

const Schedule: Result = ({ t }) => (
  <>
    <Title i={0} sub={t("when")}>
      {t("title")}
    </Title>
    <Step i={1} className="mt-3.5 grid grid-cols-7 gap-1.5" aria-hidden>
      {WEEK.map((day) => (
        <span
          key={day}
          className={cx(
            "flex h-9 items-center justify-center rounded-[9px]",
            WORKDAYS.has(day) ? "ev-focus !shadow-none" : "bg-mist",
          )}
        >
          {WORKDAYS.has(day) ? <Ico name="check" size={13} /> : null}
        </span>
      ))}
    </Step>
    <div className="mt-3.5">
      <Row i={2} icon="bell">
        {t("last")}
      </Row>
    </div>
  </>
);

const Preview: Result = ({ t }) => (
  <div className="relative">
    <Step i={0} className="ev-inset overflow-hidden rounded-xl">
      <div className="flex items-center gap-1.5 bg-mist px-3 py-2" aria-hidden>
        {[0, 1, 2].map((dot) => (
          <span key={dot} className="size-1.5 rounded-full bg-[var(--border-strong)]" />
        ))}
        <span className="ms-2 truncate font-mono text-[11px] text-muted">
          localhost:3000/checkout
        </span>
      </div>
      <div className="space-y-2 px-4 py-3.5">
        <span className="block h-2 w-1/2 rounded-full bg-mist" />
        <span className="block h-2 w-3/4 rounded-full bg-mist" />
        <span className="relative mt-3 flex h-9 items-center justify-center rounded-lg bg-ink text-[12.5px] font-medium text-paper outline-2 outline-offset-4 outline-[var(--iris)] outline-dashed">
          {t("button")}
        </span>
      </div>
    </Step>
    <Step
      i={2}
      className="relative -mt-2 ms-auto w-fit max-w-[90%] rounded-2xl rounded-se-md bg-[var(--iris)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--accent-fg)]"
    >
      {t("note")}
    </Step>
  </div>
);

const ITEMS: Array<{ key: string; icon: IconName; Result: Result }> = [
  { key: "code", icon: "pr", Result: CodeCompare },
  { key: "memory", icon: "bulb", Result: MemoryUsed },
  { key: "chrome", icon: "globe", Result: ChromeReport },
  { key: "computer", icon: "laptop", Result: ComputerExport },
  { key: "phone", icon: "phone", Result: PhoneToMac },
  { key: "handoff", icon: "swap", Result: Handoff },
  { key: "schedule", icon: "clock", Result: Schedule },
  { key: "preview", icon: "eye", Result: Preview },
];

function Arrow({ step }: { step: -1 | 1 }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={step === -1 ? "M10 3 5 8l5 5" : "m6 3 5 5-5 5"} />
    </svg>
  );
}

/** A row of cards: one job each, set as a headline over its finished result. */
function GallerySection() {
  const t = useT("landing.everyday");
  const g = useT("landing.gallery");
  return (
    <Section
      id="features"
      tight
      container="none"
      aria-labelledby="gallery-title"
      className="!pt-4 sm:!pt-8"
    >
      <div className="container-wide">
        <h2
          id="gallery-title"
          className="max-w-[760px] text-balance font-display text-[30px] font-semibold leading-[1.1] tracking-[-0.03em] sm:text-[40px]"
        >
          {t("title")}
        </h2>
        <p className="lead mt-4 max-w-[560px]">{t("lead")}</p>
      </div>
      <div data-gallery className="mt-8 sm:mt-10">
        <div
          role="region"
          aria-label={t("galleryLabel")}
          tabIndex={0}
          data-gallery-row
          className="no-scrollbar lp-gallery flex snap-x snap-mandatory gap-4 overflow-x-auto pb-2 focus-visible:rounded-[28px] focus-visible:-outline-offset-2 sm:gap-5"
        >
          {ITEMS.map(({ key, icon, Result }) => (
            <article
              key={key}
              aria-labelledby={`ev-${key}`}
              className="ev w-[82%] max-w-[372px] shrink-0 snap-start sm:w-[46%] lg:w-[31%]"
            >
              <div className="ev-card flex h-full flex-col">
                <span className="icon-tile flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-paper text-ink">
                  <Ico name={icon} size={18} />
                </span>
                <h3
                  id={`ev-${key}`}
                  className="mt-5 text-balance font-display text-[26px] font-semibold leading-[1.12] tracking-[-0.025em] text-ink sm:text-[28px]"
                >
                  {t(`items.${key}.name`)}
                </h3>
                <p className="mt-2 min-h-[44px] text-pretty text-[16px] leading-[22px] text-muted">
                  {t(`items.${key}.line`)}
                </p>
                <div className="ev-surface mt-5">
                  <Result t={t.sub(`res.${key}`)} />
                  <div className="ev-done mt-4 flex items-center gap-2 border-t border-line pt-3.5 text-[13px] font-medium text-ink">
                    <Check />
                    <span className="min-w-0 text-balance leading-[17px]">
                      {t(`items.${key}.done`)}
                    </span>
                  </div>
                </div>
              </div>
            </article>
          ))}
        </div>
        <div className="container-wide mt-6 flex justify-end gap-3">
          {([-1, 1] as const).map((step) => (
            <button
              key={step}
              type="button"
              data-gallery-step={step}
              aria-label={step === -1 ? g("previous") : g("next")}
              className="inline-flex size-11 items-center justify-center rounded-full bg-mist text-ink transition-opacity hover:bg-[color-mix(in_oklab,var(--mist)_88%,var(--ink))] disabled:opacity-35"
            >
              <Arrow step={step} />
            </button>
          ))}
        </div>
      </div>
    </Section>
  );
}

export const Gallery = withPageI18n(GallerySection);
