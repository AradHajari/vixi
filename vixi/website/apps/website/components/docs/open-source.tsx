import { CopyButton } from "@vixi/ui/components/copy-button";
import { PillLink, Reveal, Section, SectionHeading } from "@/components/marketing";
import { getT } from "@/lib/i18n/server";
import { IMAGES, IMAGE_PREFIX, IMAGE_TAG, INSTALL_COMMAND, REPO_URL } from "./constants";
import { oss } from "./strings";

/** The open-source and self-hosting section on the home page and, with `images`, the Download page. */
export async function OpenSource({ images = false }: { images?: boolean }) {
  const t = await getT();
  return (
    <Section id="open-source" tone="mist" aria-labelledby="open-source-title">
      <Reveal>
        <SectionHeading title={<span id="open-source-title">{oss(t, "landing.openSource.title")}</span>} lead={oss(t, "landing.openSource.lead")} />
      </Reveal>
      <div className="mx-auto mt-10 max-w-[860px] overflow-hidden rounded-[24px] bg-[#0B0B10] text-[#E6E6EB]">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4">
          <p className="text-[14px]">{oss(t, "landing.openSource.command")}</p>
          <CopyButton text={INSTALL_COMMAND} label={t("downloads.computer.copy")} className="min-h-11 rounded-full bg-white/10 px-4 text-[14px] font-medium text-[#E6E6EB] hover:bg-white/20" />
        </div>
        <pre dir="ltr" tabIndex={0} aria-label={oss(t, "landing.openSource.command")} className="overflow-x-auto p-5 font-mono text-[13.5px] leading-[1.7]"><code>{INSTALL_COMMAND}</code></pre>
      </div>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <PillLink href={REPO_URL} external>{oss(t, "landing.openSource.github")}</PillLink>
        <PillLink href="/docs/self-hosting" variant="secondary" className="!bg-paper">{oss(t, "nav.docs.selfHost")}</PillLink>
        <PillLink href="/docs" variant="secondary" className="!bg-paper">{oss(t, "nav.docs.label")}</PillLink>
        <PillLink href={images ? "/docs/downloads" : "/downloads"} variant="secondary" className="!bg-paper">{images ? oss(t, "landing.openSource.images") : t("footer.download")}</PillLink>
      </div>
      {images && (
        <details className="mx-auto mt-8 max-w-[860px] rounded-[24px] bg-paper px-6 py-3">
          <summary className="flex min-h-11 cursor-pointer items-center text-[16px] font-medium text-ink">{oss(t, "landing.openSource.images")}</summary>
          <ul dir="ltr" className="overflow-x-auto pb-3 font-mono text-[13.5px] leading-[2] text-muted">
            {IMAGES.map(([name]) => <li key={name} className="whitespace-nowrap">{`${IMAGE_PREFIX}${name}:${IMAGE_TAG}`}</li>)}
          </ul>
        </details>
      )}
      <p className="mx-auto mt-6 max-w-[680px] text-center text-[14.5px] text-muted">{oss(t, "landing.openSource.licence")}</p>
    </Section>
  );
}
