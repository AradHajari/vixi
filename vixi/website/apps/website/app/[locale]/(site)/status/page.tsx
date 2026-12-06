import type { Metadata } from "next";
import { connection } from "next/server";
import { runtimeConfig } from "@vixi/ui/lib/env";
import { StatusBoard } from "@/components/status-board";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getT } from "@/lib/i18n/server";
import { getTranslator } from "@/lib/i18n/translate";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "status.meta");
  return pageMetadata({ locale, path: "/status", title: t("title"), description: t("description") });
}

export default async function Status() {
  await connection();
  const { apiUrl, edgeUrl } = runtimeConfig();
  const t = await getT("status");
  return (
    <div className="bg-paper">
      <div className="container-wide pb-24 pt-14 sm:pt-20 lg:pb-32">
      <div className="max-w-[760px]">
        <h1 className="display-1">{t("title")}</h1>
        <p className="lead mt-5 max-w-[620px]">{t("lead")}</p>
        <StatusBoard apiUrl={apiUrl} edgeUrl={edgeUrl} />
        <p className="mt-10 text-[14px] text-muted">{t.rich("history", { link: (c) => <a href="https://status.tavix.dev" className="-my-3 inline-block py-3 text-iris underline decoration-[color-mix(in_oklab,var(--iris)_40%,transparent)] underline-offset-2 hover:decoration-current">{c}</a> })}</p>
      </div>
      </div>
    </div>
  );
}
