import type { Metadata } from "next";
import Link from "@vixi/ui/components/i18n/link";
import { PillLink } from "@/components/marketing";
import { SiteFooter, SiteHeader, SkipLink } from "@/components/site-chrome";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("notFound");
  return { title: t("meta.title"), robots: { index: false } };
}

const LINKS = [
  ["/use-cases", "useCases"],
  ["/integrations", "integrations"],
  ["/security", "security"],
  ["/docs", "docs"],
] as const;

/** The 404 of a locale (unknown paths under it land here via app/[locale]/[...rest]). */
export default async function NotFound() {
  const t = await getT("notFound");
  return (
    <>
      <SkipLink />
      <SiteHeader />
      <main id="main" className="bg-paper">
        <div className="container-text flex flex-col items-center pb-24 pt-20 text-center sm:pt-28 lg:pb-32 lg:pt-36">
          <p className="font-display text-[15px] font-semibold tabular-nums tracking-[-0.005em] text-muted">{t("code")}</p>
          <h1 className="display-1 mt-3">{t("title")}</h1>
          <p className="lead mt-5 max-w-[560px]">{t("lead")}</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <PillLink href="/" size="lg">{t("home")}</PillLink>
            <PillLink href="/docs" variant="secondary" size="lg" chevron>{t("help")}</PillLink>
          </div>
          <ul className="mt-16 grid w-full gap-3 text-start sm:grid-cols-2">
            {LINKS.map(([href, key]) => (
              <li key={href}>
                <Link href={href} className="group flex items-center justify-between gap-4 rounded-[22px] bg-mist px-6 py-5 transition-colors hover:bg-[color-mix(in_oklab,var(--mist)_92%,var(--ink))]">
                  <span>
                    <span className="block text-[17px] font-semibold tracking-[-0.012em] text-ink">{t(`links.${key}.title`)}</span>
                    <span className="mt-0.5 block text-[14.5px] text-muted">{t(`links.${key}.line`)}</span>
                  </span>
                  <span aria-hidden className="text-[20px] text-muted transition-transform group-hover:translate-x-0.5 rtl:-scale-x-100 rtl:group-hover:-translate-x-0.5">›</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </main>
      <SiteFooter peek={false} />
    </>
  );
}
