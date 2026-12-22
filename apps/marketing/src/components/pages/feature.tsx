import { Fragment, type ReactNode } from "react";

import type { MascotPose } from "../../ui/brand/poses";
import { cx } from "../../ui/cx";
import { useT } from "../../ui/i18n/provider";
import { PillLink, Reveal, Section, SectionHeading, type SectionTone } from "../marketing";
import { DemoVideo } from "./demo-video";
import { GetVixi, InfoCard, LinkCard, PageHero, StepList } from "./parts";

/** Shared by the three open-source tools' pages: Vixi Memory, Vixi for Chrome and Vixi Computer Use. */

export type Pair = readonly [title: string, body: string];

export interface FeatureVideo {
  file: string;
  heading: string;
  body: string;
  note: string;
  width?: number;
  height?: number;
}

export function FeatureHero({
  title,
  lead,
  pose,
  repo,
  repoLabel = "View on GitHub",
  docsHref,
  installHref,
  children,
}: {
  title: string;
  lead: string;
  pose: MascotPose;
  repo: string;
  repoLabel?: string;
  docsHref: string;
  installHref: string;
  /** A second, quieter paragraph under the buttons. */
  children?: ReactNode;
}) {
  return (
    <PageHero title={title} lead={lead} pose={pose} note={children}>
      <PillLink href={repo} size="lg" external>
        {repoLabel}
      </PillLink>
      <PillLink href={installHref} variant="secondary" size="lg">
        Install it
      </PillLink>
      <PillLink href={docsHref} variant="secondary" size="lg">
        Read the docs
      </PillLink>
    </PageHero>
  );
}

export function FeatureVideos({ folder, videos }: { folder: string; videos: FeatureVideo[] }) {
  return (
    <Section tone="mist" aria-label="Demos" className="!pt-14 sm:!pt-20">
      <div className="space-y-20 lg:space-y-28">
        {videos.map(({ file, heading, body, note, width, height }) => (
          <figure key={file}>
            <DemoVideo
              src={`/${folder}/${file}.mp4`}
              poster={`/${folder}/${file}.jpg`}
              label={heading}
              width={width}
              height={height}
            />
            <figcaption className="mt-8 grid gap-x-16 gap-y-4 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
              <h2 className="text-balance font-display text-[clamp(26px,2.8vw,38px)] font-semibold leading-[1.1] tracking-[-0.028em] text-ink">
                {heading}
              </h2>
              <div>
                <p className="body-lg text-muted">{body}</p>
                <Note className="!mt-4">{note}</Note>
              </div>
            </figcaption>
          </figure>
        ))}
      </div>
    </Section>
  );
}

export function FeatureSection({
  id,
  title,
  lead,
  tone,
  align = "center",
  children,
}: {
  id: string;
  title: string;
  lead?: ReactNode;
  tone?: SectionTone;
  align?: "center" | "left";
  children: ReactNode;
}) {
  return (
    <Section id={id} tone={tone} container={align === "left" ? "text" : "wide"}>
      <Reveal>
        <SectionHeading align={align} title={title} lead={lead} />
      </Reveal>
      <div className="mt-12 lg:mt-16">{children}</div>
    </Section>
  );
}

export function FeatureSteps({ steps }: { steps: readonly Pair[] }) {
  return <StepList steps={steps.map(([title, body]) => ({ title, body }))} />;
}

export function Topics({ topics }: { topics: ReadonlyArray<{ heading: string; body: string }> }) {
  return (
    <ul className="grid gap-4 sm:gap-5 md:grid-cols-2">
      {topics.map((topic, i) => (
        <li key={topic.heading}>
          <InfoCard title={topic.heading} body={topic.body} index={i % 2} />
        </li>
      ))}
    </ul>
  );
}

export function Note({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cx("feature-note mt-6 text-[15px] leading-relaxed text-muted", className)}>
      {children}
    </p>
  );
}

/** Horizontal bars. The first row is ours. */
export function Bars({
  rows,
  max,
}: {
  rows: ReadonlyArray<{ name: string; value: number }>;
  max: number;
}) {
  return (
    <dl className="space-y-6">
      {rows.map((row, i) => (
        <div key={row.name}>
          <dt className={cx("text-[16px]", i === 0 ? "font-semibold text-ink" : "text-muted")}>
            {row.name}
          </dt>
          <dd className="mt-2 flex items-center gap-4">
            <span className="min-w-0 flex-1">
              <span
                className={cx(
                  "block h-3 rounded-full",
                  i === 0
                    ? "bg-[var(--iris)]"
                    : "bg-[color-mix(in_oklab,var(--ink)_22%,var(--paper))]",
                )}
                style={{ width: `${(row.value / max) * 100}%` }}
              />
            </span>
            <span className="w-[72px] shrink-0 text-end text-[17px] font-semibold tabular-nums text-ink">
              {row.value.toLocaleString("en-US")}
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function HairlineList({ rows }: { rows: ReadonlyArray<readonly [string, string]> }) {
  return (
    <dl className="mx-auto max-w-[980px] divide-y divide-line border-y border-line">
      {rows.map(([lead, rest], i) => (
        <Reveal
          key={lead}
          index={i}
          className="grid gap-2 py-6 md:grid-cols-[320px_minmax(0,1fr)] md:gap-10"
        >
          <dt className="text-balance font-display text-[20px] font-semibold leading-tight tracking-[-0.018em] text-ink">
            {lead}
          </dt>
          <dd className="text-[16.5px] leading-relaxed text-muted">{rest}</dd>
        </Reveal>
      ))}
    </dl>
  );
}

function CodeBlock({ code }: { code: string }) {
  const t = useT("common");
  return (
    <div className="relative mt-4 overflow-hidden rounded-[20px] bg-[#0B0B10] text-[#E6E6EB] ring-1 ring-white/10">
      <button
        type="button"
        data-copy={code}
        data-copied={t("copied")}
        className="absolute end-2.5 top-2.5 h-9 rounded-full bg-[#26262E] px-3.5 text-[13px] font-medium transition-colors hover:bg-[#34343E]"
      >
        <span data-copy-label aria-live="polite">
          {t("copy")}
        </span>
      </button>
      <pre
        tabIndex={0}
        className="overflow-x-auto p-5 pt-14 font-mono text-[13.5px] leading-[1.75] sm:pe-24 sm:pt-5"
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

export interface InstallStep {
  id: string;
  text: ReactNode;
  code?: string;
}

export function InstallSteps({ steps }: { steps: readonly InstallStep[] }) {
  return (
    <ol className="space-y-9">
      {steps.map((step, i) => (
        <li key={step.id} className="grid grid-cols-[32px_minmax(0,1fr)] gap-4 sm:gap-6">
          <span
            aria-hidden
            className="flex size-8 items-center justify-center rounded-full bg-mist font-display text-[15px] font-semibold tabular-nums text-ink"
          >
            {i + 1}
          </span>
          <div className="feature-note min-w-0 pt-1">
            <p className="text-[17px] leading-relaxed text-ink">{step.text}</p>
            {step.code && <CodeBlock code={step.code} />}
          </div>
        </li>
      ))}
    </ol>
  );
}

const TOOLS = {
  memory: { icon: "memory", href: "/memory" },
  chrome: { icon: "browser", href: "/chrome" },
  computer: { icon: "computer", href: "/computer" },
} as const;

/** The other two tools, then the app. */
export function FeatureEnd({ current }: { current: keyof typeof TOOLS }) {
  const t = useT("pages.download.tools");
  const learnMore = useT("marketing")("learnMore");
  return (
    <Fragment>
      <Section tone="mist">
        <Reveal>
          <SectionHeading title="More open tools from Vixi." />
        </Reveal>
        <ul className="mx-auto mt-12 grid max-w-[860px] gap-4 sm:grid-cols-2 sm:gap-5">
          {(Object.keys(TOOLS) as Array<keyof typeof TOOLS>)
            .filter((tool) => tool !== current)
            .map((tool, i) => (
              <Reveal as="li" key={tool} index={i}>
                <LinkCard
                  {...TOOLS[tool]}
                  title={t(`${tool}.name`)}
                  line={t(`${tool}.line`)}
                  cta={learnMore}
                />
              </Reveal>
            ))}
        </ul>
      </Section>
      <Section tight>
        <GetVixi />
      </Section>
    </Fragment>
  );
}
