import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Reveal } from "@/components/marketing/reveal";
import { PillLink, Section } from "@/components/marketing/section";
import { Mascot, PrismGlow } from "@/components/brand/mascot";
import { JsonLd, breadcrumbLd } from "@/components/site/json-ld";
import { pageMetadata } from "@/lib/metadata";
import { PRIVACY_EMAIL, SECURITY_EMAIL, SUPPORT_EMAIL } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pages.trust.meta");
  return pageMetadata({ path: "/trust", title: t("title"), description: t("description") });
}

type Item = { title: string; body: string };

const mail = (address: string) => (
  <a href={`mailto:${address}`} className="text-iris underline underline-offset-2">{address}</a>
);

export default async function TrustPage() {
  const t = await getTranslations("pages.trust");
  const groups = t.raw("groups") as Array<{ title: string; items: Item[] }>;
  const subs = t.raw("subprocessors.items") as Array<{ name: string; purpose: string; data: string }>;

  return (
    <>
      <JsonLd data={breadcrumbLd([{ name: "Vixi AI", path: "/" }, { name: t("meta.title"), path: "/trust" }])} />

      {/* Hero */}
      <section className="relative overflow-hidden bg-paper">
        <div className="container-wide grid items-center gap-10 pb-16 pt-14 sm:pt-20 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,0.65fr)] lg:pb-20 lg:pt-24">
          <div>
            <p className="eyebrow mb-4 animate-rise">{t("hero.eyebrow")}</p>
            <h1 className="display-1 max-w-[14ch] text-balance animate-rise">{t("hero.title")}</h1>
            <p className="lead mt-6 max-w-[620px] animate-rise">{t("hero.lead")}</p>
            <div className="mt-9 flex flex-wrap gap-3 animate-rise">
              <PillLink href="/privacy" size="lg">{t("hero.primary")}</PillLink>
              <PillLink href="/security#disclosure" variant="secondary" size="lg" chevron>{t("hero.secondary")}</PillLink>
            </div>
          </div>
          <div className="relative mx-auto flex size-[240px] items-center justify-center sm:size-[320px] lg:size-[380px]">
            <PrismGlow size={340} className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
            <Mascot pose="shield" size={380} priority float className="relative h-auto w-full" />
          </div>
        </div>
      </section>

      {/* Groups */}
      <Section tone="mist">
        <div className="divide-y divide-line">
          {groups.map((g, gi) => (
            <Reveal key={g.title} index={gi} className="grid gap-6 py-12 first:pt-0 last:pb-0 lg:grid-cols-[minmax(0,0.75fr)_minmax(0,2fr)] lg:gap-10 lg:py-14">
              <h2 className="font-display text-[clamp(22px,2vw,24px)] font-semibold tracking-[-0.02em] text-ink">{g.title}</h2>
              <div className="grid gap-x-10 gap-y-8 sm:grid-cols-2">
                {g.items.map((it) => (
                  <div key={it.title}>
                    <h3 className="text-[17px] font-semibold text-ink">{it.title}</h3>
                    <p className="mt-2 text-[15.5px] leading-relaxed text-muted">
                      {t.rich(`groups.${gi}.items.${g.items.indexOf(it)}.body`, { email: () => mail(PRIVACY_EMAIL) })}
                    </p>
                  </div>
                ))}
              </div>
            </Reveal>
          ))}
        </div>
      </Section>

      {/* Subprocessors */}
      <Section>
        <Reveal className="max-w-[760px]">
          <h2 className="display-2">{t("subprocessors.title")}</h2>
          <p className="lead mt-5">{t("subprocessors.lead")}</p>
        </Reveal>
        <Reveal index={1} className="mt-12 overflow-x-auto rounded-[24px] ring-1 ring-line">
          <table className="w-full min-w-[620px] text-start text-[15px]">
            <thead className="bg-mist text-[13.5px] text-muted">
              <tr>
                <th scope="col" className="px-6 py-3.5 text-start font-medium">{t("subprocessors.head.name")}</th>
                <th scope="col" className="px-6 py-3.5 text-start font-medium">{t("subprocessors.head.purpose")}</th>
                <th scope="col" className="px-6 py-3.5 text-start font-medium">{t("subprocessors.head.where")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {subs.map((s) => (
                <tr key={s.name}>
                  <th scope="row" className="px-6 py-4 text-start font-semibold text-ink">{s.name}</th>
                  <td className="px-6 py-4 text-muted">{s.purpose}</td>
                  <td className="px-6 py-4 text-muted">{s.data}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Reveal>
        <p className="mt-6 text-[14.5px] text-muted">{t("certs")}</p>
      </Section>

      {/* Contact */}
      <Section tone="mist" container="text" tight>
        <Reveal className="flex flex-col items-center text-center">
          <h2 className="display-3">{t("contact.title")}</h2>
          <p className="body-lg mt-4 max-w-[640px] text-muted">
            {t.rich("contact.body", { privacy: () => mail(PRIVACY_EMAIL), security: () => mail(SECURITY_EMAIL), support: () => mail(SUPPORT_EMAIL) })}
          </p>
        </Reveal>
      </Section>
    </>
  );
}
