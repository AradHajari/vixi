import { GITHUB_REPOSITORY_URL, T3_CODE_REPOSITORY_URL } from "../../lib/site";
import { VixiMark } from "../../ui/brand/logo";
import { Mascot } from "../../ui/brand/mascot";
import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { richLink } from "../../ui/link";
import { DownloadButton } from "../landing/download-button";
import { PillLink, Reveal, Section, SectionHeading } from "../marketing";
import { InfoCard, PageHero } from "./parts";

const LINK = "text-iris underline underline-offset-2";

function NameCard({ id, sample, index }: { id: "symbol" | "word"; sample: string; index: number }) {
  const t = useT(`pages.about.name.${id}`);
  return (
    <Reveal index={index} inner className="media-card flex flex-col p-8 sm:p-12">
      <p className="text-[14px] font-medium text-muted">{t("label")}</p>
      <p
        aria-hidden
        className="mt-3 font-display text-[clamp(56px,7vw,88px)] font-semibold leading-none tracking-[-0.045em] text-ink"
      >
        {sample}
      </p>
      <p className="mt-3 text-[17px] text-muted">{t("meaning")}</p>
      <p className="body-lg mt-8 text-muted">{t("body")}</p>
    </Reveal>
  );
}

function AboutPageBody() {
  const t = useT("pages.about");
  return (
    <>
      <PageHero eyebrow={t("eyebrow")} title={t("title")} lead={t("lead")} pose="hello2" />

      <Section tone="mist" container="text">
        <Reveal className="max-w-[760px]">
          <h2 className="display-2">{t("story.title")}</h2>
          <div className="body-lg mt-8 space-y-5 text-muted">
            {t.raw<string[]>("story.paragraphs").map((paragraph, i) => (
              <p key={paragraph}>
                {t.rich(`story.paragraphs.${i}`, {
                  link: richLink(T3_CODE_REPOSITORY_URL, LINK),
                })}
              </p>
            ))}
          </div>
        </Reveal>
      </Section>

      <Section>
        <Reveal>
          <SectionHeading title={t("name.title")} />
        </Reveal>
        <div className="mt-12 grid gap-5 md:grid-cols-2 lg:mt-16">
          <NameCard id="symbol" sample="X" index={0} />
          <NameCard id="word" sample="vixi" index={1} />
        </div>
      </Section>

      <Section tone="ink" className="overflow-hidden">
        <div className="grid items-center gap-14 lg:grid-cols-2 lg:gap-20">
          <Reveal className="max-w-[520px]">
            <h2 className="display-2 text-balance">{t("mascot.title")}</h2>
            <p className="body-lg mt-6 text-muted">{t("mascot.body")}</p>
          </Reveal>
          <Reveal index={2}>
            <div className="mx-auto flex max-w-[520px] items-center justify-center gap-6 rounded-[34px] bg-mist px-6 py-14 ring-1 ring-line sm:gap-12 sm:px-10">
              <div className="flex flex-col items-center gap-3">
                <div className="flex h-[120px] items-center sm:h-[150px]">
                  <VixiMark size={92} className="text-ink" title={t("mascot.symbol")} />
                </div>
                <span className="text-[13px] font-medium text-muted">Vixi AI</span>
              </div>
              <span aria-hidden className="-mt-8 text-[28px] font-light text-muted">
                +
              </span>
              <div className="flex flex-col items-center gap-3">
                <div className="flex h-[120px] items-center sm:h-[150px]">
                  <Mascot pose="wave" size={150} className="h-auto w-[120px] sm:w-[150px]" />
                </div>
                <span className="text-[13px] font-medium text-muted">Vixi</span>
              </div>
            </div>
          </Reveal>
        </div>
      </Section>

      <Section tone="mist">
        <Reveal>
          <SectionHeading title={t("principles.title")} />
        </Reveal>
        <ol className="mt-12 grid gap-4 sm:grid-cols-2 sm:gap-5 lg:mt-16">
          {t.raw<Array<{ title: string; body: string }>>("principles.items").map((principle, i) => (
            <li key={principle.title}>
              <InfoCard {...principle} index={i % 2} number={i + 1} />
            </li>
          ))}
        </ol>
      </Section>

      <Section container="text">
        <Reveal className="flex flex-col items-center text-center">
          <h2 className="display-2">{t("contact.title")}</h2>
          <p className="lead mt-5 max-w-[640px]">{t("contact.lead")}</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <DownloadButton />
            <PillLink href={GITHUB_REPOSITORY_URL} variant="secondary" size="lg" chevron>
              {t("contact.github")}
            </PillLink>
          </div>
          <p className="mt-8 text-[15px] text-muted">
            {t.rich("contact.press", {
              link: richLink("/brand", LINK),
            })}
          </p>
        </Reveal>
      </Section>
    </>
  );
}

export const AboutPage = withPageI18n(AboutPageBody);
