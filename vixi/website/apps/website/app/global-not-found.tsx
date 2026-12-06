import type { Metadata } from "next";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import { PillLink } from "@/components/marketing";
import { SiteFooter, SiteHeader, SkipLink } from "@/components/site-chrome";
import { getMessages } from "@/lib/i18n/messages";
import { getTranslator } from "@/lib/i18n/translate";
import { RootDocument, baseMetadata } from "@/lib/root-document";
import "./marketing-site.css";

export const metadata: Metadata = { ...baseMetadata, title: "Page not found · Vixi AI", robots: { index: false } };

/**
 * 404 for URLs outside every root layout (e.g. an unknown /app/… path). Site URLs never get here: the proxy maps
 * them into app/[locale], whose own not-found page is localized. English.
 */
export default async function GlobalNotFound() {
  const messages = await getMessages("en");
  const t = await getTranslator("en", "notFound");
  return (
    <RootDocument>
      <I18nProvider locale="en" messages={messages}>
        <SkipLink />
        <SiteHeader />
        <main id="main" className="bg-paper">
          <div className="container-text flex flex-col items-center pb-24 pt-20 text-center sm:pt-28 lg:pb-32 lg:pt-36">
            <p className="font-display text-[15px] font-semibold tabular-nums text-muted">{t("code")}</p>
            <h1 className="display-1 mt-3">{t("title")}</h1>
            <p className="lead mt-5 max-w-[560px]">{t("lead")}</p>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              <PillLink href="/" size="lg">{t("home")}</PillLink>
              <PillLink href="/docs" variant="secondary" size="lg" chevron>{t("help")}</PillLink>
            </div>
          </div>
        </main>
        <SiteFooter peek={false} />
      </I18nProvider>
    </RootDocument>
  );
}
