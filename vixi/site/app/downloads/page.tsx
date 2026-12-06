import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { Mascot, PrismGlow } from "@/components/brand/mascot";
import { CopyCommand } from "@/components/downloads/copy-command";
import { OsDownloadButton, type OsChoice } from "@/components/downloads/os-button";
import { Icon, type IconName } from "@/components/marketing/icons";
import { Reveal } from "@/components/marketing/reveal";
import { LearnMore, PillLink, Section } from "@/components/marketing/section";
import { download, SELF_HOST, type Download } from "@/lib/downloads";
import { pageMetadata } from "@/lib/metadata";
import { APP_URL, RELEASES_URL, REPO_URL, SIGN_UP_URL } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("downloads.meta");
  return pageMetadata({ path: "/downloads", title: t("title"), description: t("description") });
}

/** A section heading in the old page's style: left-aligned title and a short lead. */
function Group({ id, title, lead, children }: { id: string; title: string; lead: string; children: ReactNode }) {
  return (
    <div id={id} className="mt-16 scroll-mt-20 first:mt-0 sm:mt-20">
      <h2 className="font-display text-[clamp(30px,3.2vw,42px)] font-semibold leading-[1.1] tracking-[-0.03em] text-ink">{title}</h2>
      <p className="mt-3 max-w-[640px] text-[17px] leading-[1.6] text-muted">{lead}</p>
      <Reveal inner className="mt-8 grid gap-4">{children}</Reveal>
    </div>
  );
}

function Card({ icon, title, sub, children }: { icon: IconName; title: string; sub: ReactNode; children?: ReactNode }) {
  return (
    <div className="lp-card-mist flex flex-col p-7">
      <Icon name={icon} className="size-[26px] text-ink" />
      <h3 className="mt-10 text-[19px] font-semibold tracking-[-0.012em] text-ink">{title}</h3>
      <div className="mt-1.5 text-[14px] leading-[1.45] text-muted">{sub}</div>
      {children && <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-3">{children}</div>}
    </div>
  );
}

function Get({ d, label, soon }: { d: Download; label: string; soon: string }) {
  if (!d.available) return <span className="inline-flex min-h-11 items-center rounded-full bg-paper px-5 text-[15px] font-medium text-muted shadow-[inset_0_0_0_1px_var(--line)] dark:bg-cloud">{soon}</span>;
  return <a href={d.url} className="btn-pill btn-pill-primary btn-pill-sm min-h-11 px-5 text-[16px]">{label}</a>;
}

export default async function DownloadsPage() {
  const t = await getTranslations("downloads");
  const soon = t("comingSoon");
  const macArm = download("mac-arm64");
  const macIntel = download("mac-x64");
  const win = download("win-x64");
  const appImage = download("linux-appimage");
  const appImageArm = download("linux-appimage-arm64");
  const deb = download("linux-deb");
  const ios = download("ios-store");
  const apk = download("android-apk");
  const play = download("android-play");
  const choices: OsChoice[] = [
    { os: "mac", label: t("hero.downloadFor", { os: t("os.mac") }), url: macArm.available ? macArm.url : "#desktop" },
    { os: "windows", label: t("hero.downloadFor", { os: t("os.windows") }), url: win.available ? win.url : "#desktop" },
    { os: "linux", label: t("hero.downloadFor", { os: t("os.linux") }), url: appImage.available ? appImage.url : "#desktop" },
  ];

  return (
    <>
      <Section className="!pb-0 !pt-10 sm:!pt-14" innerClassName="flex flex-col items-center text-center">
        <div className="relative grid size-[230px] place-items-center">
          <PrismGlow size={260} blur={50} className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
          <Mascot pose="devices" size={176} priority float className="relative" alt="" />
        </div>
        <h1 className="display-1">{t("hero.title")}</h1>
        <p className="lead mt-5 max-w-[560px]">{t("hero.lead")}</p>
        <div className="mt-8 flex flex-col items-center justify-center gap-3 min-[560px]:flex-row min-[560px]:flex-wrap">
          <OsDownloadButton choices={choices} />
          <a href={APP_URL} className="btn-pill btn-pill-secondary btn-pill-lg">{t("hero.openWeb")}</a>
        </div>
        <p className="mt-5 text-[14px] text-muted">
          {t.rich("hero.allReleases", { link: (c) => <a href={RELEASES_URL} className="text-iris underline underline-offset-2">{c}</a> })}
        </p>
      </Section>

      <Section className="!pt-14 sm:!pt-16">
        <Group id="web" title={t("web.title")} lead={t("web.lead")}>
          <div className="grid gap-4 md:grid-cols-2">
            <Card icon="globe" title={t("web.card")} sub={t("web.sub")}>
              <a href={APP_URL} className="btn-pill btn-pill-primary btn-pill-sm min-h-11 px-5 text-[16px]">{t("web.cta")}</a>
            </Card>
          </div>
        </Group>

        <Group id="mobile" title={t("mobile.title")} lead={t("mobile.lead")}>
          <div className="grid gap-4 md:grid-cols-2">
            <Card icon="phone" title={t("mobile.ios")} sub={ios.requires}>
              <Get d={ios} label={t("mobile.appStore")} soon={soon} />
            </Card>
            <Card icon="android" title={t("mobile.android")} sub={apk.requires}>
              <Get d={apk} label={t("mobile.apk")} soon={soon} />
              {play.available
                ? <a href={play.url} className="btn-pill btn-pill-secondary btn-pill-sm min-h-11 px-5 text-[16px]">{t("mobile.googlePlay")}</a>
                : <span className="text-[13px] text-muted">{t("mobile.googlePlay")} · {soon}</span>}
            </Card>
          </div>
        </Group>

        <Group id="desktop" title={t("desktop.title")} lead={t("desktop.lead")}>
          <div className="grid gap-4 md:grid-cols-3">
            <Card icon="apple" title={t("desktop.mac")} sub={<>{macArm.requires}<br />{macIntel.requires}</>}>
              <Get d={macArm} label={t("desktop.macArm")} soon={soon} />
              <Get d={macIntel} label={t("desktop.macIntel")} soon={soon} />
            </Card>
            <Card icon="windows" title={t("desktop.windows")} sub={<>{win.requires}<br /><span className="font-mono text-[12.5px]">{win.file}</span></>}>
              <Get d={win} label={t("desktop.download")} soon={soon} />
            </Card>
            <Card icon="linux" title={t("desktop.linux")} sub={<>{appImage.requires}<br /><span className="font-mono text-[12.5px]">{appImage.file}</span></>}>
              <Get d={appImage} label={t("desktop.linuxX64")} soon={soon} />
              <Get d={appImageArm} label={t("desktop.linuxArm")} soon={soon} />
              {deb.available && <a href={deb.url} className="text-[14px] text-iris underline underline-offset-2">{t("desktop.alsoDeb")}</a>}
            </Card>
          </div>
        </Group>

        <div id="cloud" className="lp-card-mist mt-16 flex scroll-mt-20 flex-col gap-5 p-8 sm:mt-24 sm:flex-row sm:items-center sm:justify-between sm:p-9">
          <div className="max-w-[620px]">
            <h2 className="flex items-center gap-2.5 font-display text-[21px] font-semibold tracking-[-0.02em] text-ink">
              <Icon name="cloud" className="size-[22px]" />{t("cloud.title")}
            </h2>
            <p className="mt-2 text-[16px] leading-[1.55] text-muted">{t("cloud.body")}</p>
          </div>
          <LearnMore href="/pricing">{t("cloud.cta")}</LearnMore>
        </div>
      </Section>

      <Section tone="mist" id="self-host" innerClassName="flex flex-col items-center text-center">
        <h2 className="display-2">{t("selfHost.title")}</h2>
        <p className="lead mt-5 max-w-[640px]">{t("selfHost.lead")}</p>
        <div className="mt-10 w-full max-w-[860px] text-start">
          <CopyCommand command={SELF_HOST.install} label={t("selfHost.label")} copy={t("selfHost.copy")} copied={t("selfHost.copied")} />
        </div>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <PillLink href={REPO_URL}>{t("selfHost.github")}</PillLink>
          <PillLink href="/docs/self-host" variant="secondary" className="!bg-paper">{t("selfHost.guide")}</PillLink>
          <PillLink href={SELF_HOST.compose} variant="secondary" className="!bg-paper">{t("selfHost.compose")}</PillLink>
        </div>
        <p className="mt-8 text-[14px] text-muted">{t("selfHost.license")}</p>
      </Section>

      <Section innerClassName="flex flex-col items-center text-center">
        <div className="relative grid size-[220px] place-items-center">
          <PrismGlow size={260} blur={50} className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
          <Mascot pose="wave" size={180} float className="relative" />
        </div>
        <h2 className="display-1 mt-2">{t("closing.title")}</h2>
        <p className="lead mt-4 max-w-[560px]">{t("closing.lead")}</p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <PillLink href={SIGN_UP_URL} size="lg">{t("closing.getVixi")}</PillLink>
          <PillLink href="/pricing" size="lg" variant="secondary" chevron>{t("closing.pricing")}</PillLink>
        </div>
      </Section>
    </>
  );
}
