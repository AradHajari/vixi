import type { Metadata } from "next";
import Link from "@vixi/ui/components/i18n/link";
import type { ReactNode } from "react";
import { Mascot } from "@vixi/ui/components/brand/mascot";
import { LearnMore, PillLink, PrismGlow, Reveal, Section, SectionHeading } from "@/components/marketing";
import { Faq, type FaqItem } from "@/components/pages/faq";
import { Checks, FeatureRow } from "@/components/pages/feature-row";
import { USE_CASE_PATHS } from "@/components/use-cases/use-case-icon";
import {
  ActivityVisual, ApprovalVisual, FoldersVisual, MemoryVisual, PaymentSeal, PermissionDial, VaultVisual,
} from "@/components/pages/security-visuals";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getT } from "@/lib/i18n/server";
import { getTranslator } from "@/lib/i18n/translate";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "security.meta");
  return pageMetadata({ locale, path: "/security", title: t("title"), description: t("description") });
}

const PILLARS: Array<{ href: string; key: string; icon: ReactNode }> = [
  { href: "#approvals", key: "approvals", icon: <path d="M5 12.5 9.5 17 19 7.5" /> },
  { href: "#payments", key: "payments", icon: <><rect x="3.5" y="6" width="17" height="12" rx="2.5" /><path d="M3.5 10h17M7 14.5h4" /></> },
  { href: "#vault", key: "vault", icon: <><rect x="5" y="10.5" width="14" height="10" rx="2.2" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" /></> },
  { href: "#memory", key: "memory", icon: USE_CASE_PATHS.memory },
];

const MODES = ["manual", "smart", "auto"] as const;

export default async function Security() {
  const t = await getT("security");
  const faq: FaqItem[] = t.raw<Array<{ q: string; a: string }>>("faq").map((f, i) =>
    i === 3 ? { q: f.q, a: t.rich(`faq.${i}.a`, { link: (c) => <Link href="/privacy" className="text-iris underline underline-offset-2">{c}</Link> }) } : f,
  );
  return (
    <>
      {/* Hero */}
      <section className="relative overflow-hidden bg-paper">
        <div className="container-wide grid items-center gap-6 pb-16 pt-14 sm:pt-20 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,0.6fr)] lg:pb-24 lg:pt-28">
          <div className="animate-rise">
            <p className="eyebrow mb-4">{t("hero.eyebrow")}</p>
            <h1 className="display-1 lg:!text-[clamp(64px,6vw,88px)]">{t("hero.title")}</h1>
            <p className="lead mt-6 max-w-[600px]">{t("hero.lead")}</p>
          </div>
          <div className="relative mx-auto flex size-[220px] items-center justify-center sm:size-[280px] lg:size-[320px]">
            <PrismGlow size="78%" className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
            <Mascot pose="shield" size={320} priority float className="relative h-auto w-full" sizes="(min-width: 1024px) 320px, 280px" />
          </div>
        </div>
        <div className="container-wide pb-16 lg:pb-24">
          <ul className="grid gap-px overflow-hidden rounded-[28px] bg-line ring-1 ring-line sm:grid-cols-2 lg:grid-cols-4">
            {PILLARS.map((p, i) => (
              <Reveal as="li" key={p.href} index={i} inner className="bg-paper">
                <a href={p.href} className="group flex h-full items-start gap-3.5 p-6 transition-colors hover:bg-cloud sm:p-7">
                  <svg viewBox="0 0 24 24" className="icon-glyph size-6 shrink-0 text-ink" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{p.icon}</svg>
                  <span className="flex min-w-0 flex-col">
                    <span className="font-display text-[19px] font-semibold leading-6 tracking-[-0.018em] text-ink">{t(`pillars.${p.key}.title`)}</span>
                    <span className="mt-1.5 text-[15px] leading-snug text-muted">{t(`pillars.${p.key}.body`)}</span>
                  </span>
                </a>
              </Reveal>
            ))}
          </ul>
        </div>
      </section>

      {/* Approvals + modes */}
      <Section tone="mist" id="approvals">
        <FeatureRow
          title={t("approvals.title")}
          visual={<ApprovalVisual />}
        >
          <p>{t("approvals.body")}</p>
          <Checks className="!mt-7" items={t.raw<string[]>("approvals.checks")} />
        </FeatureRow>
        <div className="mt-24 grid items-center gap-12 lg:mt-32 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-20">
          <Reveal className="max-w-[520px]">
            <h3 className="font-display text-[clamp(28px,3vw,40px)] font-semibold leading-[1.1] tracking-[-0.028em] text-ink">{t("modes.title")}</h3>
            <dl className="mt-7 space-y-5">
              {MODES.map((m) => (
                <div key={m} className="border-s-2 border-line ps-5">
                  <dt className="text-[17px] font-semibold tracking-[-0.01em] text-ink">{t(`modes.${m}.name`)}</dt>
                  <dd className="mt-1 text-[16px] leading-relaxed text-muted">{t(`modes.${m}.body`)}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-6 text-[15px] leading-relaxed text-muted">{t("modes.note")}</p>
          </Reveal>
          <Reveal index={2}><PermissionDial /></Reveal>
        </div>
      </Section>

      {/* Signed payments */}
      <Section tone="ink" id="payments">
        <FeatureRow
          title={t("payments.title")}
          visual={<PaymentSeal />}
        >
          <p>{t("payments.body")}</p>
          <Checks className="!mt-7" items={t.raw<string[]>("payments.checks")} />
        </FeatureRow>
      </Section>

      {/* Vault */}
      <Section id="vault">
        <FeatureRow
          reverse
          title={t("vault.title")}
          visual={<VaultVisual />}
        >
          <p>{t("vault.body")}</p>
          <Checks className="!mt-7" items={t.raw<string[]>("vault.checks")} />
        </FeatureRow>
      </Section>

      {/* Activity + memory */}
      <Section tone="mist" id="memory">
        <Reveal><SectionHeading title={t("memory.title")} lead={t("memory.lead")} /></Reveal>
        <div className="mt-14 grid gap-5 lg:mt-20 lg:grid-cols-2 [&>*]:min-w-0">
          <Reveal index={1} inner className="rounded-[clamp(24px,2.6vw,34px)] bg-paper p-6 ring-1 ring-line sm:p-10" id="activity">
            <h3 className="display-3">{t("memory.activity.title")}</h3>
            <p className="mt-2 text-[16px] leading-relaxed text-muted">{t("memory.activity.body")}</p>
            <div className="mt-8 rounded-[22px] bg-cloud p-5 ring-1 ring-line sm:p-6"><ActivityVisual /></div>
          </Reveal>
          <Reveal index={2} inner className="rounded-[clamp(24px,2.6vw,34px)] bg-paper p-6 ring-1 ring-line sm:p-10">
            <h3 className="display-3">{t("memory.controls.title")}</h3>
            <p className="mt-2 text-[16px] leading-relaxed text-muted">{t("memory.controls.body")}</p>
            <div className="mt-8 rounded-[22px] bg-mist p-4 sm:p-5"><MemoryVisual /></div>
          </Reveal>
        </div>
      </Section>

      {/* Computer */}
      <Section id="computer">
        <FeatureRow title={t("computer.title")} visual={<FoldersVisual />}>
          <p>{t("computer.body")}</p>
          <LearnMore href="/downloads">{t("computer.link")}</LearnMore>
        </FeatureRow>
      </Section>

      {/* Data use */}
      <Section tone="mist" id="data">
        <Reveal><SectionHeading title={t("data.title")} lead={t("data.lead")} /></Reveal>
        <div className="mt-14 grid gap-5 md:grid-cols-3 lg:mt-20">
          {t.raw<Array<{ title: string; body: string }>>("data.items").map(({ title, body }, i) => (
            <Reveal key={title} index={i} inner className="rounded-[28px] bg-paper p-7 ring-1 ring-line sm:p-8">
              <h3 className="font-display text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">{title}</h3>
              <p className="mt-3 text-[16px] leading-relaxed text-muted">{body}</p>
            </Reveal>
          ))}
        </div>
        <p className="mt-10 text-center"><LearnMore href="/privacy">{t("data.link")}</LearnMore></p>
      </Section>

      {/* Vixi AI for Work: the trust center */}
      <Section tight id="work">
        <Reveal className="flex flex-col items-start gap-6 rounded-[clamp(24px,2.6vw,34px)] bg-mist p-7 ring-1 ring-line sm:p-10 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-[640px]">
            <h2 className="display-3">{t("work.title")}</h2>
            <p className="mt-2 text-[16px] leading-relaxed text-muted">{t("work.body")}</p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-3">
            <PillLink href="/trust" variant="secondary" chevron>{t("work.link")}</PillLink>
            <PillLink href="/enterprise" variant="secondary" chevron>{t("work.enterprise")}</PillLink>
          </div>
        </Reveal>
      </Section>

      {/* FAQ */}
      <Section container="text" id="faq">
        <h2 className="display-2 mb-10 text-center sm:mb-14">{t("faqTitle")}</h2>
        <Faq items={faq} />
      </Section>

      {/* CTA */}
      <Section tone="mist" tight>
        <Reveal className="flex flex-col items-center text-center">
          <h2 className="display-2">{t("cta.title")}</h2>
          <p className="lead mt-5 max-w-[560px]">{t("cta.lead")}</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <PillLink href="https://app.tavix.dev/sign-up" size="lg">{t("cta.getTuti")}</PillLink>
            <PillLink href="/docs/connections#approval-modes" variant="secondary" size="lg" chevron>{t("cta.how")}</PillLink>
          </div>
        </Reveal>
      </Section>
    </>
  );
}
