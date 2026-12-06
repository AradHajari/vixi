import Link from "@vixi/ui/components/i18n/link";
import { Chevron, PillLink, Reveal, Section, SectionHeading } from "@/components/marketing";
import { getT } from "@/lib/i18n/server";

/** Every capability, each linking to its docs page (the docs pages themselves are English). */
const ITEMS = [
  ["research", "/docs/research"],
  ["browser", "/docs/your-browser"],
  ["computers", "/docs/computers"],
  ["coding", "/docs/coding"],
  ["files", "/docs/files"],
  ["memory", "/docs/memory"],
  ["helpers", "/docs/delegation"],
  ["automations", "/docs/automations"],
  ["calendar", "/docs/calendar"],
  ["apps", "/docs/integrations"],
  ["messaging", "/docs/messaging"],
  ["shopping", "/docs/shopping"],
  ["payments", "/docs/payments"],
  ["maps", "/docs/maps-weather"],
  ["learn", "/docs/learn"],
  ["teams", "/docs/teams"],
] as const;

export async function Capabilities() {
  const t = (await getT()).sub("landing.capabilities");
  return (
    <Section id="capabilities" aria-labelledby="capabilities-title">
      <Reveal>
        <SectionHeading title={<span id="capabilities-title">{t("title")}</span>} lead={t("lead")} />
      </Reveal>
      <ul className="mt-12 grid gap-3 sm:mt-14 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4">
        {ITEMS.map(([id, href], i) => (
          <Reveal as="li" key={id} index={i % 4}>
            <Link href={href} className="lp-card card-lift group flex h-full flex-col p-5">
              <span className="font-display text-[17px] font-semibold leading-snug tracking-[-0.018em] text-ink">
                {t(`items.${id}.name`)}
                <Chevron className="ms-1.5 inline-block align-[-0.04em] text-muted transition-transform group-hover:translate-x-0.5 rtl:group-hover:-translate-x-0.5" />
              </span>
              <span className="mt-1.5 block text-[15px] leading-snug text-muted">{t(`items.${id}.line`)}</span>
            </Link>
          </Reveal>
        ))}
      </ul>
      <Reveal className="mt-10 flex flex-wrap justify-center gap-3">
        <PillLink href="/docs/what-is-vixi">{t("intro")}</PillLink>
        <PillLink href="/docs/quickstart" variant="secondary">{t("quickstart")}</PillLink>
      </Reveal>
    </Section>
  );
}
