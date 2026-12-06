import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { Icon, type IconName } from "@/components/marketing/icons";
import { Reveal } from "@/components/marketing/reveal";
import { PillLink, Section, SectionHeading } from "@/components/marketing/section";
import { cx } from "@/lib/cx";

type T = Awaited<ReturnType<typeof getTranslations<"showcase.security">>>;
const panel = "rounded-[20px] bg-white/[0.05] p-4 ring-1 ring-white/10";

/** An approval Vixi is waiting on. Static picture: the real buttons are in the app. */
function Sheet({ t }: { t: T }) {
  return (
    <div className={panel}>
      <div className="flex items-center gap-3">
        <span className="inline-flex size-8 items-center justify-center rounded-[10px] bg-white/10 text-white"><Icon name="trash" className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-semibold text-white">{t("sheet.title")}</p>
          <p className="text-[12.5px] text-white/60">{t("sheet.waiting")}</p>
        </div>
      </div>
      <div className="mt-4 flex justify-end gap-2 text-[13.5px] font-medium">
        <span className="inline-flex h-9 items-center rounded-full bg-white/10 px-4 text-white">{t("sheet.deny")}</span>
        <span className="inline-flex h-9 items-center rounded-full bg-[#13804d] px-4 text-white">{t("sheet.approve")}</span>
      </div>
    </div>
  );
}

/** A task in progress, with a steering message and Stop. */
function Steer({ t }: { t: T }) {
  return (
    <div className={panel}>
      <div className="flex items-center gap-3">
        <span className="relative inline-flex size-8 items-center justify-center rounded-full bg-white/10">
          <span className="size-2 rounded-full bg-[#5fe3b0]" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-semibold text-white">{t("steer.task")}</p>
          <p className="truncate text-[12.5px] text-white/60">{t("steer.status")}</p>
        </div>
        <span className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white/10 px-3 text-[13px] font-medium text-white">
          <span className="size-2.5 rounded-[2px] bg-white" />{t("steer.stop")}
        </span>
      </div>
      <div className="mt-4 flex items-center gap-2 rounded-full bg-white/[0.06] py-1 ps-4 pe-1 ring-1 ring-white/10">
        <p className="min-w-0 flex-1 truncate text-[13.5px] text-white/85">{t("steer.message")}</p>
        <span className="inline-flex h-8 items-center rounded-full bg-white px-3.5 text-[13px] font-medium text-[#0b0b10]">{t("steer.send")}</span>
      </div>
    </div>
  );
}

function Vault({ t }: { t: T }) {
  return (
    <div className="space-y-2">
      {(t.raw("vault.items") as string[]).map((k) => (
        <div key={k} className="flex items-center gap-3 rounded-2xl bg-white/[0.05] px-4 py-3 text-[14px] ring-1 ring-white/10">
          <Icon name="lock" className="size-4 text-white/60" />
          <span className="flex-1 text-white" dir="ltr">{k}</span>
          <span aria-hidden className="font-mono tracking-wider text-white/50">••••••••••</span>
        </div>
      ))}
      <p className="px-1 pt-1 text-[13px] text-white/60">{t("vault.note")}</p>
    </div>
  );
}

function Modes({ t }: { t: T }) {
  const m = t.raw("modes") as { label: string; options: string[]; selected: number; descriptions: string[]; rows: Array<[string, string]>; allowed: string };
  return (
    <div className={panel}>
      <p className="text-[12.5px] font-medium text-white/60">{m.label}</p>
      <div className="mt-2 grid grid-cols-3 gap-1 rounded-full bg-white/[0.06] p-1 ring-1 ring-white/10">
        {m.options.map((o, i) => (
          <span key={o} aria-current={i === m.selected ? "true" : undefined} className={cx("inline-flex h-8 items-center justify-center rounded-full text-[13.5px] font-medium", i === m.selected ? "bg-white text-[#0b0b10]" : "text-white/65")}>{o}</span>
        ))}
      </div>
      <p className="mt-3 px-1 text-[13px] text-white/75">{m.descriptions[m.selected]}</p>
      <dl className="mt-3 divide-y divide-white/10">
        {m.rows.map(([k, v]) => (
          <div key={k} className="flex items-center justify-between gap-3 px-1 py-2 text-[13px]">
            <dt className="truncate text-white/85">{k}</dt>
            <dd className={cx("shrink-0 rounded-full px-2 py-0.5 text-[12px] font-medium", v === m.allowed ? "bg-white/10 text-white/70" : "bg-[#5b4ff5]/30 text-[#d9d5ff]")}>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** "You approve what matters." The dark band: four pillars, each with a picture of what you see in the app. */
export async function Security() {
  const t = await getTranslations("showcase.security");
  const pillars: Array<{ key: string; icon: IconName; visual: ReactNode }> = [
    { key: "approval", icon: "shield", visual: <Sheet t={t} /> },
    { key: "steer", icon: "repeat", visual: <Steer t={t} /> },
    { key: "vault", icon: "lock", visual: <Vault t={t} /> },
    { key: "modes", icon: "dial", visual: <Modes t={t} /> },
  ];
  return (
    <Section id="security" tone="ink" aria-labelledby="security-title">
      <span aria-hidden className="prism-line absolute inset-x-0 top-0 opacity-60 [mask-image:linear-gradient(90deg,transparent,#000_25%,#000_75%,transparent)]" />
      <Reveal><SectionHeading id="security-title" title={t("title")} lead={t("lead")} /></Reveal>
      <div className="mt-14 grid grid-cols-[minmax(0,1fr)] gap-4 sm:mt-16 md:grid-cols-2 md:gap-5">
        {pillars.map((p, i) => (
          <Reveal key={p.key} index={i} inner className="lp-ink-card flex flex-col p-7 sm:p-9">
            <div className="flex items-start gap-3.5">
              <Icon name={p.icon} className="mt-[2px] size-7 shrink-0 text-white/75" />
              <h3 className="display-3 min-w-0 text-white">{t(`pillars.${p.key}`)}</h3>
            </div>
            <div className="mt-8">{p.visual}</div>
          </Reveal>
        ))}
      </div>
      <Reveal className="mt-12 flex justify-center">
        <PillLink href="/security" variant="secondary" chevron>{t("button")}</PillLink>
      </Reveal>
    </Section>
  );
}
