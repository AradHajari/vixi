import { getTranslations } from "next-intl/server";
import { Mascot } from "@/components/brand/mascot";
import { Icon, type IconName } from "@/components/marketing/icons";
import { Reveal } from "@/components/marketing/reveal";
import { PillLink, Section, SectionHeading } from "@/components/marketing/section";
import { APP_URL } from "@/lib/site";

type Card = { title: string; status: string; rows: Array<[string, string]>; you: string; vixi: string; wake: string; devices: string };

/** Vixi Cloud on the home page: your own private Vixi, hosted by Vixi AI. Features left, a picture of your Vixi right. */
export async function Cloud() {
  const t = await getTranslations("showcase.cloud");
  const features = t.raw("features") as Array<{ icon: IconName; title: string; body: string }>;
  const card = t.raw("card") as Card;
  return (
    <Section id="cloud" tone="mist" aria-labelledby="cloud-title">
      <div className="grid items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,460px)] lg:gap-16">
        <div>
          <Reveal><SectionHeading id="cloud-title" align="left" eyebrow={t("eyebrow")} title={<span className="block max-w-[13ch]">{t("title")}</span>} lead={t("lead")} /></Reveal>
          <ul className="mt-10 grid gap-x-8 gap-y-7 sm:grid-cols-2">
            {features.map((f, i) => (
              <Reveal as="li" key={f.title} index={i} className="flex gap-3.5">
                <Icon name={f.icon} className="mt-[2px] size-6 shrink-0 text-ink/70" />
                <div className="min-w-0">
                  <h3 className="text-[17px] font-semibold tracking-[-0.012em] text-ink">{f.title}</h3>
                  <p className="mt-1 text-[15px] leading-snug text-muted">{f.body}</p>
                </div>
              </Reveal>
            ))}
          </ul>
          <Reveal className="mt-10 flex flex-wrap gap-3">
            <PillLink href={APP_URL} size="lg" chevron>{t("cta")}</PillLink>
            <PillLink href="/pricing" variant="secondary" size="lg">{t("cta2")}</PillLink>
          </Reveal>
        </div>
        <Reveal inner className="lp-card p-5 sm:p-6">
          <div aria-hidden inert className="space-y-4">
            <div className="flex items-center gap-3">
              <Mascot pose="morning" size={44} className="size-11 object-contain" />
              <p className="min-w-0 flex-1 text-[15px] font-semibold text-ink">{card.title}</p>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-success-soft px-2.5 py-1 text-[12.5px] font-medium text-success-text">
                <span className="size-1.5 rounded-full bg-success" />{card.status}
              </span>
            </div>
            <dl className="divide-y divide-line rounded-[20px] px-4 ring-1 ring-line">
              {card.rows.map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-3 py-2.5 text-[14px]">
                  <dt className="text-muted">{k}</dt><dd className="font-medium text-ink">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="flex items-center gap-2 text-[12.5px] text-muted"><Icon name="clock" className="size-3.5" />{card.wake}</p>
            <p className="ms-auto w-fit max-w-[88%] rounded-[20px] rounded-ee-[6px] bg-ink px-4 py-2.5 text-[15px] leading-[21px] text-paper">{card.you}</p>
            <p className="max-w-[90%] rounded-[20px] rounded-es-[6px] bg-mist px-4 py-2.5 text-[15px] leading-[21px] text-ink">{card.vixi}</p>
            <p className="flex items-center gap-2 border-t border-line pt-4 text-[13px] text-muted">
              <Icon name="devices" className="size-4" />{card.devices}
            </p>
          </div>
        </Reveal>
      </div>
    </Section>
  );
}
