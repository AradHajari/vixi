import Link from "@vixi/ui/components/i18n/link";
import { Chevron, Reveal, Section } from "@/components/marketing";
import { getT } from "@/lib/i18n/server";

/**
 * A quiet "Using Vixi at work?" band that points at /enterprise. Copy: workStrip.* (`variant` picks workStrip.<variant>
 * for pages that need their own words, e.g. integrations, downloads, about). Place it above a page's closing CTA.
 */
export async function WorkStrip({ variant, tone = "paper" }: { variant?: "integrations" | "downloads" | "about"; tone?: "paper" | "mist" }) {
  const t = await getT(variant ? `workStrip.${variant}` : "workStrip");
  const cta = (await getT("workStrip"))("cta");
  return (
    <Section tight tone={tone} aria-label={t("title")}>
      <Reveal>
        <Link href="/enterprise" data-testid="work-strip" className="card-lift flex flex-col items-start gap-4 rounded-[24px] bg-mist px-7 py-6 sm:flex-row sm:items-center sm:gap-8 sm:px-9">
          <div className="min-w-0 flex-1">
            <p className="font-display text-[19px] font-semibold tracking-[-0.018em] text-ink">{t("title")}</p>
            <p className="mt-1 max-w-[620px] text-[15.5px] leading-relaxed text-muted">{t("body")}</p>
          </div>
          <span className="link-more shrink-0 text-[16px]" aria-hidden><span>{cta}</span><Chevron /></span>
        </Link>
      </Reveal>
    </Section>
  );
}
