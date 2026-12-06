import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { pageMetadata } from "@/lib/metadata";

/**
 * A static redirect page. The site is a static export, so the real redirect is an nginx rule; this page is the
 * fallback for any other host: an instant meta refresh, noindex, and a plain link.
 */
export async function redirectMetadata(path: string, label: string): Promise<Metadata> {
  const t = await getTranslations("pages.redirect");
  const title = t("title", { target: label });
  return pageMetadata({ path, title, description: title, noindex: true });
}

export async function Redirect({ to, label }: { to: string; label: string }) {
  const t = await getTranslations("pages.redirect");
  const external = /^https?:/.test(to);
  const cls = "text-iris underline underline-offset-2";
  return (
    <section className="bg-paper">
      <meta httpEquiv="refresh" content={`0;url=${to}`} />
      <div className="container-text flex min-h-[50vh] flex-col items-center justify-center py-24 text-center">
        <h1 className="display-3">{t("title", { target: label })}</h1>
        <p className="mt-4 text-[17px] text-muted">
          {t("body")}{" "}
          {external ? <a href={to} className={cls}>{to.replace(/^https?:\/\//, "")}</a> : <Link href={to} className={cls}>{to}</Link>}
        </p>
      </div>
    </section>
  );
}
