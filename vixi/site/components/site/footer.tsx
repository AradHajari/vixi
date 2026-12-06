import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Logo } from "@/components/brand/logo";
import { UPSTREAM_URL } from "@/lib/site";
import { FOOTER } from "./nav-data";
import { LanguageSwitcher } from "./language-switcher";
import { FooterPeek } from "./footer-peek";

const external = (href: string) => /^https?:/.test(href);

export async function SiteFooter() {
  const t = await getTranslations("common");
  return (
    <footer className="bg-mist text-[12.5px] leading-[1.45] text-muted">
      <div className="container-wide pt-12 sm:pt-14">
        <div className="border-b border-line pb-6">
          <Link href="/" className="inline-flex min-h-11 items-center" aria-label={t("header.home")}><Logo size={18} /></Link>
          <p className="mt-3 max-w-[560px] text-[13px] leading-[1.5]">{t("footer.blurb")}</p>
        </div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-9 py-9 sm:grid-cols-3 lg:grid-cols-5">
          {FOOTER.map((col) => (
            <div key={col.key}>
              <h2 className="mb-1 text-[12.5px] font-semibold text-ink sm:mb-3">{t(`footer.${col.key}`)}</h2>
              <ul>
                {col.links.map((l) => {
                  const label = l.key.startsWith("useCase.") ? t(`nav.${l.key}`) : t(`footer.links.${l.key}`);
                  const cls = "flex min-h-11 items-center transition-colors hover:text-ink hover:underline hover:underline-offset-2";
                  return (
                    <li key={l.href}>
                      {external(l.href) ? <a href={l.href} className={cls}>{label}</a> : <Link href={l.href} className={cls}>{label}</Link>}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
        <div className="relative flex flex-col gap-2 border-t border-line pb-8 pt-5 sm:flex-row sm:items-center sm:gap-6 sm:pe-24">
          <p>{t("footer.copyright", { year: new Date().getFullYear() })}</p>
          <p>
            {t.rich("footer.credit", {
              link: (chunks) => <a href={UPSTREAM_URL} className="underline underline-offset-2 hover:text-ink">{chunks}</a>,
            })}
          </p>
          <LanguageSwitcher variant="footer" className="sm:ms-auto" />
          <FooterPeek />
        </div>
      </div>
    </footer>
  );
}
