import type { ReactNode } from "react";

import { type DownloadId, LATEST_RELEASE_URL } from "../../lib/releases";
import { WEB_APP_URL } from "../../lib/site";
import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { richLink } from "../../ui/link";
import { Icon, type IconName } from "../landing/bits";
import { Commands } from "../landing/install-command";
import { type LineIconName, Reveal, Section } from "../marketing";
import { LinkCard, PageHero } from "./parts";

const richCode = (text: ReactNode) => (
  <code className="rounded-md bg-mist px-1.5 py-0.5 font-mono text-[0.88em] text-ink">{text}</code>
);

/** `scripts/download-page.ts` replaces the release page with the file, and adds its size. */
function DownloadLink({
  id,
  children,
  className,
  os,
}: {
  id: DownloadId;
  children: ReactNode;
  className: string;
  /** Shown in the hero on this system only. */
  os?: string;
}) {
  return (
    <a
      href={LATEST_RELEASE_URL}
      data-download={id}
      data-for-os={os}
      data-hero-download={os && ""}
      className={className}
    >
      <span>
        {children}
        <span data-download-size />
      </span>
    </a>
  );
}

const HERO_DOWNLOADS: Array<{ os: "mac" | "windows" | "linux" | "android"; id: DownloadId }> = [
  { os: "mac", id: "macArm" },
  { os: "windows", id: "windows" },
  { os: "linux", id: "linux" },
  { os: "android", id: "android" },
];

function Group({
  id,
  title,
  lead,
  children,
}: {
  id: string;
  title: string;
  lead: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-24">
      <Reveal className="mb-7 max-w-[640px]">
        <h2 className="font-display text-[clamp(28px,3vw,40px)] font-semibold leading-[1.1] tracking-[-0.028em] text-ink">
          {title}
        </h2>
        <p className="mt-3 text-[17px] leading-relaxed text-muted">{lead}</p>
      </Reveal>
      {children}
    </section>
  );
}

function Platform({
  icon,
  name,
  detail,
  children,
}: {
  icon: IconName;
  name: string;
  detail: string;
  children?: ReactNode;
}) {
  return (
    <div className="icon-host flex h-full flex-col rounded-[24px] bg-mist p-6 sm:p-7">
      <Icon name={icon} className="icon-glyph size-8 text-ink" />
      <h3 className="mt-6 text-[19px] font-semibold tracking-[-0.014em] text-ink sm:mt-8">
        {name}
      </h3>
      <p className="mt-1 text-[15px] leading-snug text-muted">{detail}</p>
      {children && <div className="mt-auto flex flex-col items-start gap-3 pt-6">{children}</div>}
    </div>
  );
}

const SECONDARY = "link-more text-[15px]";

const TOOLS: Array<{ key: string; icon: LineIconName; href: string }> = [
  { key: "memory", icon: "memory", href: "/memory" },
  { key: "chrome", icon: "browser", href: "/chrome" },
  { key: "computer", icon: "computer", href: "/computer" },
];

function DownloadPageBody() {
  const t = useT("pages.download");
  const button = useT("downloadButton");
  const learnMore = useT("marketing")("learnMore");
  return (
    <>
      <PageHero title={t("title")} lead={t("lead")} pose="devices">
        {HERO_DOWNLOADS.map(({ os, id }) => (
          <DownloadLink key={os} id={id} os={os} className="btn-pill btn-pill-primary btn-pill-lg">
            {button(os)}
          </DownloadLink>
        ))}
        <a
          href={WEB_APP_URL}
          data-for-os="ios unknown"
          className="btn-pill btn-pill-primary btn-pill-lg"
        >
          {t("openWeb")}
        </a>
        <a
          href={WEB_APP_URL}
          data-for-os="mac windows linux android"
          className="btn-pill btn-pill-secondary btn-pill-lg"
        >
          {t("openWeb")}
        </a>
        <p
          data-version={t.raw<string>("version")}
          className="min-h-6 basis-full pt-1 text-[14px] text-muted opacity-0 transition-opacity"
        >
          <span data-version-text /> ·{" "}
          <a href={LATEST_RELEASE_URL} className="text-iris underline-offset-2 hover:underline">
            {t("releaseNotes")}
          </a>
        </p>
      </PageHero>

      <div className="bg-paper pb-24 lg:pb-32">
        <div className="container-wide space-y-16 lg:space-y-24">
          <Group id="computer" title={t("computer.title")} lead={t("computer.lead")}>
            <div className="grid gap-4 md:grid-cols-3">
              <Platform icon="laptop" name="Mac" detail={t("computer.mac")}>
                <DownloadLink id="macArm" className="btn-pill btn-pill-primary">
                  {t("computer.macArm")}
                </DownloadLink>
                <DownloadLink id="macIntel" className={SECONDARY}>
                  {t("computer.macIntel")}
                </DownloadLink>
              </Platform>
              <Platform icon="windows" name="Windows" detail={t("computer.windows")}>
                <DownloadLink id="windows" className="btn-pill btn-pill-primary">
                  {t("download")}
                </DownloadLink>
              </Platform>
              <Platform icon="terminal" name="Linux" detail={t("computer.linux")}>
                <DownloadLink id="linux" className="btn-pill btn-pill-primary">
                  {t("download")}
                </DownloadLink>
                <DownloadLink id="linuxDeb" className={SECONDARY}>
                  {t("computer.linuxDeb")}
                </DownloadLink>
              </Platform>
            </div>
          </Group>

          <Group id="phone" title={t("phone.title")} lead={t("phone.lead")}>
            <span id="mobile" className="absolute" aria-hidden />
            <div className="grid gap-4 md:grid-cols-2">
              <Platform icon="android" name="Android" detail={t("phone.android")}>
                <DownloadLink id="android" className="btn-pill btn-pill-primary">
                  {t("phone.androidGet")}
                </DownloadLink>
              </Platform>
              <Platform icon="android" name="iPhone" detail={t("phone.iphone")}>
                <a href={WEB_APP_URL} className="btn-pill btn-pill-secondary !bg-paper">
                  {t("openWeb")}
                </a>
              </Platform>
            </div>
          </Group>

          <Group id="web" title={t("web.title")} lead={t("web.lead")}>
            <div className="flex flex-col items-start justify-between gap-6 rounded-[24px] bg-mist p-6 sm:flex-row sm:items-center sm:p-7">
              <div className="icon-host flex items-start gap-5">
                <Icon name="globe" className="icon-glyph size-8 shrink-0 text-ink" />
                <div>
                  <h3 className="text-[19px] font-semibold tracking-[-0.014em] text-ink">
                    {t("web.name")}
                  </h3>
                  <p className="mt-1 text-[15px] leading-snug text-muted">{t("web.detail")}</p>
                </div>
              </div>
              <a href={WEB_APP_URL} className="btn-pill btn-pill-primary shrink-0">
                {t("openWeb")}
              </a>
            </div>
          </Group>

          <Group
            id="terminal"
            title={t("terminal.title")}
            lead={t.rich("terminal.lead", {
              cmd: richCode,
            })}
          >
            <Commands />
            <p className="mt-5 text-[15px] text-muted">
              {t.rich("terminal.note", {
                link: richLink("/docs/install", "text-iris underline-offset-2 hover:underline"),
              })}
            </p>
          </Group>
        </div>
      </div>

      <Section tone="mist" id="tools">
        <Reveal className="max-w-[760px]">
          <h2 className="display-2">{t("tools.title")}</h2>
          <p className="lead mt-5">{t("tools.lead")}</p>
        </Reveal>
        <ul className="mt-12 grid gap-4 md:grid-cols-3 md:gap-5">
          {TOOLS.map((tool, i) => (
            <Reveal as="li" key={tool.key} index={i}>
              <LinkCard
                icon={tool.icon}
                title={t(`tools.${tool.key}.name`)}
                line={t(`tools.${tool.key}.line`)}
                cta={learnMore}
                href={tool.href}
              />
            </Reveal>
          ))}
        </ul>
      </Section>
    </>
  );
}

export const DownloadPage = withPageI18n(DownloadPageBody);
