import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { StatusBoard } from "@/components/pages/status-board";
import { pageMetadata } from "@/lib/metadata";
import { APP_URL, SITE_URL, SUPPORT_EMAIL } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pages.status.meta");
  return pageMetadata({ path: "/status", title: t("title"), description: t("description") });
}

export default async function StatusPage() {
  const t = await getTranslations("pages.status");
  return (
    <section className="bg-paper">
      <div className="container-wide pb-24 pt-16 sm:pt-20 lg:pb-32 lg:pt-24">
        <div className="max-w-[760px]">
          <h1 className="display-1 animate-rise">{t("hero.title")}</h1>
          <p className="lead mt-6 max-w-[600px] animate-rise">{t("hero.lead")}</p>
          <div className="mt-12">
            <StatusBoard
              services={[
                { id: "site", name: t("services.site.name"), host: t("services.site.host"), url: SITE_URL },
                { id: "accounts", name: t("services.accounts.name"), host: t("services.accounts.host"), url: APP_URL },
                { id: "agents", name: t("services.agents.name"), host: t.raw("services.agents.host") as string, note: t("services.agents.note") },
              ]}
              s={{
                checking: t("summary.checking"),
                ok: t("summary.ok"),
                partial: t("summary.partial"),
                refresh: t("summary.refresh"),
                stateChecking: t("state.checking"),
                reachable: t("state.reachable"),
                unreachable: t("state.unreachable"),
                notChecked: t("state.notChecked"),
                lastChecked: t.raw("lastChecked") as string,
              }}
            />
          </div>
          <p className="mt-10 max-w-[640px] text-[15px] leading-relaxed text-muted">{t("note")}</p>
          <p className="mt-3 text-[15px] text-muted">
            {t.rich("help", { email: () => <a href={`mailto:${SUPPORT_EMAIL}`} className="text-iris underline underline-offset-2">{SUPPORT_EMAIL}</a> })}
          </p>
        </div>
      </div>
    </section>
  );
}
