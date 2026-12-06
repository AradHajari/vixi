import type { Metadata } from "next";
import Link from "@vixi/ui/components/i18n/link";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getT } from "@/lib/i18n/server";
import { getTranslator } from "@/lib/i18n/translate";
import "@/components/pages/pages.css";

/** Public support address. Owner to confirm the mailbox exists before the App Store submission. */
export const SUPPORT_EMAIL = "support@tavix.dev";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "support.meta");
  return pageMetadata({ locale, path: "/support", title: t("title"), description: t("description") });
}

/** /support: contact, how to delete an account, how to report an AI answer. Also the App Store "Support URL". */
export default async function Support() {
  const t = await getT("support");
  return (
    <div className="bg-paper">
      <header className="border-b border-line">
        <div className="container-text pb-10 pt-14 sm:pt-20 lg:pb-14">
          <h1 className="display-1">{t("title")}</h1>
          <p className="lead mt-5 max-w-[620px]">{t("lead")}</p>
        </div>
      </header>
      <div className="container-text pb-24 pt-8 lg:pb-32 lg:pt-14">
        <article className="prose-tavix min-w-0">
          <h2 id="contact">{t("contact.title")}</h2>
          <p>{t("contact.body")}</p>
          <p><a href={`mailto:${SUPPORT_EMAIL}`} data-testid="support-email" className="btn-pill btn-pill-primary">{t("contact.cta")}</a> <span dir="ltr">{SUPPORT_EMAIL}</span></p>

          <h2 id="delete-account">{t("delete.title")}</h2>
          <ol>{t.raw<string[]>("delete.steps").map((x) => <li key={x}>{x}</li>)}</ol>
          <p>{t("delete.after")}</p>

          <h2 id="report">{t("report.title")}</h2>
          <p>{t("report.body")}</p>

          <h2 id="more">{t("links.title")}</h2>
          <ul>
            <li><Link href="/privacy">{t("links.privacy")}</Link></li>
            <li><Link href="/terms">{t("links.terms")}</Link></li>
            <li><Link href="/docs">{t("links.docs")}</Link></li>
            <li><Link href="/status">{t("links.status")}</Link></li>
          </ul>
        </article>
      </div>
    </div>
  );
}
