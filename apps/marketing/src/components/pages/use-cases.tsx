import type { ReactNode } from "react";

import type { MascotPose } from "../../ui/brand/poses";
import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { DownloadButton } from "../landing/download-button";
import {
  Chevron,
  type LineIconName,
  LearnMore,
  Reveal,
  Section,
  SectionHeading,
} from "../marketing";
import { Faq } from "../marketing/faq";
import { Checks, GetVixi, LinkCard, PageHero, StepList } from "./parts";

const CARDS = {
  coding: { icon: "coding", href: "/use-cases/coding" },
  pullRequests: { icon: "pullRequest", href: "/use-cases/pull-requests" },
  devices: { icon: "devices", href: "/use-cases/devices" },
  memory: { icon: "memory", href: "/memory" },
  chrome: { icon: "browser", href: "/chrome" },
  computer: { icon: "computer", href: "/computer" },
} satisfies Record<string, { icon: LineIconName; href: string }>;

type CardId = keyof typeof CARDS;

function Cards({ ids }: { ids: readonly CardId[] }) {
  const t = useT("pages.useCases");
  return (
    <ul className="grid gap-4 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3">
      {ids.map((id, i) => (
        <Reveal as="li" key={id} index={i % 3}>
          <LinkCard
            {...CARDS[id]}
            title={t(`cards.${id}.title`)}
            line={t(`cards.${id}.line`)}
            cta={t("seeHow")}
          />
        </Reveal>
      ))}
    </ul>
  );
}

function UseCasesPageBody() {
  const t = useT("pages.useCases");
  return (
    <>
      <PageHero title={t("title")} lead={t("lead")} pose="wave" />
      <Section tone="mist">
        <Cards ids={Object.keys(CARDS) as CardId[]} />
      </Section>
      <Section tight>
        <GetVixi />
      </Section>
    </>
  );
}

export const UseCasesPage = withPageI18n(UseCasesPageBody);

const DETAIL: Record<
  "coding" | "pullRequests" | "devices",
  { pose: MascotPose; related: CardId[] }
> = {
  coding: { pose: "code", related: ["pullRequests", "memory", "devices"] },
  pullRequests: { pose: "branch", related: ["coding", "chrome", "devices"] },
  devices: { pose: "devices", related: ["coding", "memory", "computer"] },
};

export type UseCaseId = keyof typeof DETAIL;

function PromptList({ prompts }: { prompts: string[] }) {
  const t = useT("pages.useCases");
  const common = useT("common");
  return (
    <ul className="grid gap-3">
      {prompts.map((prompt) => (
        <li key={prompt}>
          <button
            type="button"
            data-copy={prompt}
            data-copied={common("copied")}
            aria-label={`${t("copyPrompt")}: ${prompt}`}
            className="group flex w-full items-center justify-between gap-5 rounded-[20px] bg-paper px-5 py-4 text-start ring-1 ring-line transition-shadow duration-200 hover:ring-[color-mix(in_oklab,var(--line)_40%,var(--ink))] sm:px-6 sm:py-5"
          >
            <span className="text-[17px] leading-snug tracking-[-0.01em] text-ink sm:text-[18px]">
              {prompt}
            </span>
            <span
              data-copy-label
              aria-live="polite"
              className="inline-flex h-7 shrink-0 items-center rounded-full bg-mist px-3 text-[12.5px] font-medium text-ink/80 ring-1 ring-inset ring-line group-hover:text-ink"
            >
              {common("copy")}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** One feature in depth. `children` is its demo. */
function UseCasePageBody({ id, children }: { id: UseCaseId; children: ReactNode }) {
  const t = useT("pages.useCases");
  const page = useT(`pages.useCases.${id}`);
  const { pose, related } = DETAIL[id];
  return (
    <>
      <PageHero
        layout="split"
        eyebrow={page("eyebrow")}
        title={page("headline")}
        lead={page("lead")}
        pose={pose}
      >
        <DownloadButton />
        <a href="#demo" className="btn-pill btn-pill-secondary btn-pill-lg">
          {t("seeHow")}
          <Chevron className="ms-1 rotate-90" />
        </a>
      </PageHero>

      <Section tone="mist" id="demo">
        <Reveal>
          <SectionHeading title={t("watch")} />
        </Reveal>
        <div className="mt-10 lg:mt-12">{children}</div>
      </Section>

      <Section>
        <Reveal>
          <SectionHeading title={t("does")} />
        </Reveal>
        <div className="mt-12 grid gap-5 lg:mt-16 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <Reveal inner className="rounded-[28px] bg-paper p-7 ring-1 ring-line sm:p-10">
            <h3 className="text-[15px] font-semibold text-iris">{t("stepByStep")}</h3>
            <Checks
              className="mt-6 space-y-5 [&_li]:text-[17px] sm:[&_li]:text-[18px]"
              items={page.raw<string[]>("steps")}
            />
          </Reveal>
          <Reveal index={1} inner className="rounded-[28px] bg-mist p-7 sm:p-10">
            <h3 className="text-[15px] font-semibold text-muted">{t("youTitle")}</h3>
            <Checks
              className="mt-6 space-y-5 [&_li]:text-[17px] sm:[&_li]:text-[18px]"
              items={page.raw<string[]>("you")}
            />
          </Reveal>
        </div>
      </Section>

      <Section tone="mist" id="how">
        <Reveal>
          <SectionHeading title={t("howTitle")} />
        </Reveal>
        <StepList className="mt-12 lg:mt-16" steps={page.raw("how")} />
      </Section>

      <Section>
        <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-20">
          <Reveal>
            <h2 className="display-2">{t("askTitle")}</h2>
            <p className="lead mt-5 max-w-[440px]">{t("askLead")}</p>
          </Reveal>
          <Reveal index={2}>
            <PromptList prompts={page.raw<string[]>("prompts")} />
          </Reveal>
        </div>
      </Section>

      <Section tone="mist" container="text" id="faq">
        <Reveal>
          <SectionHeading title={t("faqTitle")} />
        </Reveal>
        <Faq namespace={`pages.useCases.${id}.faqs`} className="mt-12" />
      </Section>

      <Section>
        <Reveal className="mb-10 flex flex-wrap items-end justify-between gap-4 lg:mb-14">
          <h2 className="display-2">{t("relatedTitle")}</h2>
          <LearnMore href="/use-cases">{t("all")}</LearnMore>
        </Reveal>
        <Cards ids={related} />
      </Section>

      <Section tone="mist" tight>
        <GetVixi />
      </Section>
    </>
  );
}

export const UseCasePage = withPageI18n(UseCasePageBody);
