import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Reveal } from "@/components/marketing/reveal";
import { Chevron, PillLink, Section, SectionHeading } from "@/components/marketing/section";

/** Every capability, each linking to the page that explains it. `soon`: not live yet, labelled as such. */
const ITEMS: { id: string; href: string; soon?: boolean }[] = [
  { id: "research", href: "/docs/getting-started" },
  { id: "browser", href: "/docs/desktop" },
  { id: "computers", href: "/use-cases/devices" },
  { id: "coding", href: "/use-cases/coding" },
  { id: "files", href: "/docs/desktop" },
  { id: "memory", href: "/use-cases/memory" },
  { id: "helpers", href: "/docs/getting-started" },
  { id: "automations", href: "/docs/getting-started" },
  { id: "calendar", href: "/use-cases/calendar" },
  { id: "apps", href: "/integrations" },
  { id: "messaging", href: "/use-cases/slack" },
  { id: "voice", href: "/docs/mobile" },
  { id: "images", href: "/docs" },
  { id: "maps", href: "/use-cases/travel" },
  { id: "shopping", href: "/use-cases/shopping" },
  { id: "payments", href: "/use-cases/payments", soon: true },
];

export async function Capabilities() {
  const t = await getTranslations("home.capabilities");
  return (
    <Section id="capabilities" aria-labelledby="capabilities-title">
      <Reveal>
        <SectionHeading id="capabilities-title" title={t("title")} lead={t("lead")} />
      </Reveal>
      <ul className="mt-12 grid gap-3 sm:mt-14 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4">
        {ITEMS.map(({ id, href, soon }, i) => (
          <Reveal as="li" key={id} index={i % 4}>
            <Link href={href} className="lp-card card-lift group flex h-full flex-col p-5">
              <span className="font-display text-[17px] font-semibold leading-snug tracking-[-0.018em] text-ink">
                {t(`items.${id}.name`)}
                <Chevron className="ms-1.5 inline-block align-[-0.04em] text-muted transition-transform group-hover:translate-x-0.5" />
              </span>
              <span className="mt-1.5 block text-[15px] leading-snug text-muted">{t(`items.${id}.line`)}</span>
              {soon && <span className="mt-3 w-fit rounded-full bg-accent-soft px-2 py-0.5 text-[12px] font-medium text-iris-ink dark:text-iris">{t("soon")}</span>}
            </Link>
          </Reveal>
        ))}
      </ul>
      <Reveal className="mt-10 flex flex-wrap justify-center gap-3">
        <PillLink href="/docs">{t("intro")}</PillLink>
        <PillLink href="/docs/getting-started" variant="secondary">{t("start")}</PillLink>
      </Reveal>
    </Section>
  );
}
