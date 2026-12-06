import type { ReactNode } from "react";
import { AppGlyph, PillLink, Reveal, Section, SectionHeading } from "@/components/marketing";
import { ApprovalActions, ApprovalScope, ApprovalText, ModeSelector } from "@/components/pages/interactive";
import type { Translator } from "@vixi/ui/lib/i18n/format";
import { getT } from "@/lib/i18n/server";
import { Icon, type IconName } from "./bits";

function ApprovalSheet({ t }: { t: Translator }) {
  return (
    <ApprovalScope tone="ink" className="rounded-[20px] bg-white/[0.05] p-4 ring-1 ring-white/10">
      <div className="flex items-center gap-3">
        <AppGlyph app="gmail" size={32} decorative />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-semibold text-white">{t("sheet.title")}</p>
          <ApprovalText className="text-[12.5px] text-white/55" idle={<p>{t("sheet.waiting")}</p>} done={<p>{t("sheet.sent")}</p>} denied={<p>{t("sheet.notSent")}</p>} />
        </div>
      </div>
      <ApprovalActions className="mt-4" size="sm" deny={t("sheet.deny")} approve={t("sheet.approve")} done={t("sheet.done")} denied={t("sheet.notSent")} />
    </ApprovalScope>
  );
}

/** A payment approval: green Pay, then the Face ID status line (no seal icon). */
function Seal({ t }: { t: Translator }) {
  return (
    <ApprovalScope tone="ink" className="rounded-[20px] bg-white/[0.05] p-4 ring-1 ring-white/10">
      <div className="flex items-baseline justify-between gap-3 text-[14px]">
        <p className="truncate font-semibold text-white">{t("seal.merchant")}</p>
        <p className="shrink-0 font-semibold tabular-nums text-white">{t("seal.amount")}</p>
      </div>
      <ApprovalText
        className="mt-0.5 text-[12.5px] text-white/55"
        idle={<p>{t("seal.limit")}</p>}
        done={<p>{t.rich("seal.approved", { b: (c) => <span className="font-semibold text-white">{c}</span> })}</p>}
      />
      <ApprovalActions className="mt-4" size="sm" approve={t("seal.pay")} done={t("seal.paid")} />
    </ApprovalScope>
  );
}

function Vault({ t }: { t: Translator }) {
  return (
    <div className="space-y-2">
      {[["netflix.com", "••••••••••"], ["spotify.com", "••••••••••"], ["github.com", "••••••••••"], ["amazon.com", "••••••••••"]].map(([k, v]) => (
        <div key={k} aria-hidden inert className="flex items-center gap-3 rounded-2xl bg-white/[0.05] px-4 py-3 text-[14px] ring-1 ring-white/10">
          <Icon name="lock" className="size-4 text-white/60" />
          <span className="flex-1 text-white" dir="ltr">{k}</span>
          <span className="font-mono tracking-wider text-white/50">{v}</span>
        </div>
      ))}
      <p className="px-1 pt-1 text-[12.5px] text-white/55">{t("vault.note")}</p>
    </div>
  );
}

function Dial() {
  return <ModeSelector tone="ink" />;
}

/** Copy: landing.security.pillars.<key> */
const pillars = (t: Translator): { key: string; icon: IconName; visual: ReactNode }[] => [
  { key: "approval", icon: "shield", visual: <ApprovalSheet t={t} /> },
  { key: "payments", icon: "seal", visual: <Seal t={t} /> },
  { key: "vault", icon: "lock", visual: <Vault t={t} /> },
  { key: "modes", icon: "dial", visual: <Dial /> },
];

/** You stay in control: the dark band (black in light mode; a lifted mist band with a prism hairline in dark mode). */
export async function Security() {
  const t = await getT("landing.security");
  return (
    <Section id="security" tone="ink" className="lp-band">
      <span aria-hidden className="prism-line absolute inset-x-0 top-0 opacity-60 [mask-image:linear-gradient(90deg,transparent,#000_25%,#000_75%,transparent)]" />
      <Reveal>
        <SectionHeading
          title={t("title")}
          lead={t("lead")}
        />
      </Reveal>
      <div className="mt-14 grid grid-cols-[minmax(0,1fr)] gap-4 sm:mt-16 md:grid-cols-2 md:gap-5">
        {pillars(t).map((p, i) => (
          <Reveal key={p.key} index={i} inner className="lp-ink-card icon-host flex flex-col p-7 sm:p-9">
            <div className="flex items-start gap-3.5">
              <Icon name={p.icon} className="icon-glyph mt-[2px] size-7 shrink-0 text-white/75" />
              <div className="min-w-0">
                <h3 className="display-3 text-white">{t(`pillars.${p.key}`)}</h3>
              </div>
            </div>
            <div className="mt-8"><div className="w-full">{p.visual}</div></div>
          </Reveal>
        ))}
      </div>
      <Reveal className="mt-12 flex justify-center">
        <PillLink href="/security" variant="secondary" chevron>{t("button")}</PillLink>
      </Reveal>
    </Section>
  );
}
