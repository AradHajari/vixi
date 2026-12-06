import { getTranslations } from "next-intl/server";
import { CopyCommand } from "@/components/demos/copy-command";
import { Icon } from "@/components/marketing/icons";
import { PillLink, Section, SectionHeading } from "@/components/marketing/section";
import { SELF_HOST } from "@/lib/downloads";
import { REPO_URL } from "@/lib/site";

/** "Open source. Host it yourself." The install command, then links to the repo, self-host guide, docs and downloads. */
export async function OpenSource() {
  const t = await getTranslations("showcase.openSource");
  return (
    <Section id="open-source" tone="mist" aria-labelledby="open-source-title">
      <SectionHeading id="open-source-title" title={t("title")} lead={t("lead")} />
      <div className="mt-10 sm:mt-12">
        <CopyCommand command={SELF_HOST.install} title={t("command")} copy={t("copy")} copied={t("copied")} />
      </div>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <PillLink href={REPO_URL} className="gap-2" newTab><Icon name="github" className="size-4" />{t("github")}</PillLink>
        <PillLink href="/docs/self-host" variant="secondary" className="!bg-paper">{t("selfHost")}</PillLink>
        <PillLink href="/docs" variant="secondary" className="!bg-paper">{t("docs")}</PillLink>
        <PillLink href="/downloads" variant="secondary" className="!bg-paper">{t("download")}</PillLink>
      </div>
      <p className="mx-auto mt-8 max-w-[640px] text-balance text-center text-[14.5px] text-muted">{t("licence")}</p>
    </Section>
  );
}
