import { getTranslations } from "next-intl/server";
import { Mascot } from "@/components/brand/mascot";
import { Icon, type IconName } from "@/components/marketing/icons";
import { Reveal } from "@/components/marketing/reveal";
import { LearnMore, Section, SectionHeading } from "@/components/marketing/section";
import { MOBILE_DOWNLOADS } from "@/lib/downloads";
import { cx } from "@/lib/cx";
import "./part1/part1.css";

const APPS: { id: string; icon: IconName }[] = [
  { id: "gmail", icon: "mail" }, { id: "calendar", icon: "calendar" }, { id: "drive", icon: "folder" }, { id: "slack", icon: "hash" },
  { id: "github", icon: "branch" }, { id: "whatsapp", icon: "whatsapp" }, { id: "telegram", icon: "send" }, { id: "claude", icon: "asterisk" },
  { id: "codex", icon: "braces" }, { id: "terminal", icon: "terminal" }, { id: "browser", icon: "globe" },
];

const iosLive = MOBILE_DOWNLOADS.some((d) => d.platform === "ios" && d.available);
const PLATFORMS: { key: string; icon: IconName; live: boolean }[] = [
  { key: "web", icon: "globe", live: true },
  { key: "android", icon: "android", live: true },
  { key: "iphone", icon: "phone", live: iosLive },
  { key: "desktop", icon: "laptop", live: true },
];

function Check({ className }: { className?: string }) {
  return <svg viewBox="0 0 16 16" className={cx("size-3.5 shrink-0", className)} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m3.5 8.4 2.9 2.9 6.1-6.6" /></svg>;
}

function Pdf({ size = 32 }: { size?: number }) {
  return <span className="inline-grid shrink-0 place-items-center rounded-md bg-danger-soft text-[9px] font-bold text-danger-text" style={{ width: size, height: size }}>PDF</span>;
}

/** Everything together: ask on the phone, Vixi works on the computer at home. Then where Vixi runs and the apps it uses. */
export async function Devices() {
  const t = await getTranslations("home.devices");
  const rows = t.raw("card.rows") as [string, string][];
  return (
    <Section id="integrations" aria-labelledby="devices-title" className="!pt-16 sm:!pt-24">
      <Reveal>
        <SectionHeading id="devices-title" title={t("title")} />
      </Reveal>

      <Reveal className="mt-14 sm:mt-16">
        <div className="app-window">
          <p className="sr-only">{t("srSummary")}</p>
          <div aria-hidden className="relative flex h-11 items-center justify-center border-b border-line bg-cloud/60 px-4">
            <span className="absolute start-4 flex gap-1.5">{[0, 1, 2].map((i) => <span key={i} className="size-2.5 rounded-full bg-line" />)}</span>
            <span className="flex items-center gap-2 text-[13px] text-ink">
              <Mascot pose="devices" size={30} className="-my-2" />
              Vixi <span className="text-muted">· {t("windowTitle")}</span>
            </span>
          </div>
          <div aria-hidden className="grid lg:grid-cols-[455px_minmax(0,1fr)]">
            {/* Chat */}
            <div className="reveal-inner is-in flex flex-col gap-3 border-line p-4 sm:p-5 lg:border-e">
              <div className="flex flex-col items-end gap-1">
                <p className="max-w-[88%] rounded-[20px] rounded-ee-[6px] bg-bubble px-4 py-2.5 text-[14px] leading-[20px] text-bubble-fg">{t("ask")}</p>
                <p className="flex items-center gap-1 text-[11.5px] text-muted"><Icon name="send" className="!size-3" />{t("askFrom")}</p>
              </div>
              <p className="flex items-center gap-1.5 text-[12.5px] text-success-text"><Check className="size-3" />{t("doneLine")}</p>
              <p className="flex items-center gap-2 text-[12.5px] text-success-text">
                <span className="text-muted">›</span>
                <span className="flex gap-1">{(["search", "file"] as const).map((n) => <span key={n} className="inline-grid size-5 place-items-center rounded-md bg-success-soft"><Icon name={n} className="!size-3" /></span>)}</span>
                {t("steps")}
              </p>
              <div className="flex items-center gap-3 rounded-[16px] px-3.5 py-3 ring-1 ring-line">
                <Pdf />
                <span className="min-w-0"><span className="block truncate text-[13.5px] font-medium text-ink">{t("file")}</span><span className="block text-[12px] text-muted">{t("fileMeta")}</span></span>
              </div>
              <div className="rounded-[16px] bg-cloud px-3.5 pt-3 ring-1 ring-line">
                <p className="text-[13px] font-semibold text-ink">{t("card.title")}</p>
                <dl className="mt-1.5">
                  {rows.map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-3 border-t border-line py-2 text-[13px] first:border-t-0"><dt className="text-muted">{k}</dt><dd className="truncate text-ink">{v}</dd></div>
                  ))}
                </dl>
                <p className="flex items-center gap-1.5 border-t border-line py-2.5 text-[13px] font-medium text-success-text"><Check />{t("card.status")}</p>
              </div>
              <p className="text-[14px] leading-[21px] text-ink">{t("answer")}</p>
              <div className="mt-1 flex items-center rounded-full bg-mist py-1.5 pe-1.5 ps-4 text-[14px] text-muted">
                <span className="flex-1">{t("composer")}</span>
                <Icon name="mic" className="me-2 !size-4" />
                <span className="inline-grid size-8 place-items-center rounded-full bg-paper text-muted ring-1 ring-line">↑</span>
              </div>
            </div>
            {/* Stage: phone away, Mac at home */}
            <div className="hidden items-end gap-4 px-8 py-10 sm:grid sm:grid-cols-[170px_minmax(0,1fr)_minmax(0,330px)]">
              <figure className="flex flex-col items-center gap-4">
                <div className="dv-phone flex h-[330px] w-[160px] flex-col gap-2 overflow-hidden p-2.5 pt-3">
                  <div className="mx-auto h-4 w-14 rounded-full bg-ink" />
                  <p className="text-center text-[12px] font-semibold text-ink">{t("phone.app")}</p>
                  <p className="ms-auto max-w-[90%] rounded-2xl rounded-ee-md bg-bubble px-2.5 py-1.5 text-[10.5px] leading-[14px] text-bubble-fg">{t("phone.ask")}</p>
                  <div className="rounded-xl p-2 ring-1 ring-line">
                    <div className="flex items-center gap-1.5"><Pdf size={24} /><span className="truncate text-[10.5px] font-medium text-ink">{t("file")}</span></div>
                    <p className="mt-1.5 flex items-center gap-1 text-[10px] font-medium text-success-text"><Check className="size-2.5" />{t("phone.sent")}</p>
                  </div>
                  <div className="mt-auto flex items-center rounded-full bg-mist px-2.5 py-1.5 text-[10.5px] text-muted">{t("phone.input")}<Icon name="mic" className="ms-auto !size-3" /></div>
                </div>
                <figcaption className="text-[14px] text-muted">{t("phoneCaption")}</figcaption>
              </figure>
              <div className="dv-relay mb-[190px]" />
              <figure className="flex flex-col items-center gap-4">
                <div className="w-full">
                  <div className="dv-laptop aspect-[16/10] w-full p-[9px]">
                    <div className="flex h-full flex-col overflow-hidden rounded-[6px] bg-cloud">
                      <div className="mx-auto mt-3 w-[82%] rounded-[10px] bg-paper p-3 shadow-[var(--e-1)]">
                        <p className="border-b border-line pb-1.5 text-center text-[10.5px] text-muted">{t("mac.window")}</p>
                        <p className="mt-2 text-[12px] font-semibold text-ink">{t("mac.title")}</p>
                        <div className="mt-2 grid grid-cols-2 gap-1.5">
                          {[[t("mac.seat"), "14C"], [t("mac.gate"), "B12"]].map(([k, v]) => (
                            <div key={k} className="rounded-md px-2 py-1 ring-1 ring-iris/60"><p className="text-[9px] text-muted">{k}</p><p className="text-[11px] font-semibold text-ink">{v}</p></div>
                          ))}
                        </div>
                        <p className="mt-2 flex items-center gap-1 text-[10px] font-medium text-success-text"><Check className="size-2.5" />{t("mac.status")}</p>
                      </div>
                    </div>
                  </div>
                  <div className="dv-base -mx-3" />
                </div>
                <figcaption className="text-[14px] text-muted">{t("macCaption")}</figcaption>
              </figure>
            </div>
          </div>
        </div>
      </Reveal>

      <div className="mt-14 grid gap-12 border-t border-line pt-12 sm:mt-16 lg:grid-cols-2 lg:gap-16">
        <Reveal>
          <h3 className="display-3">{t("whereItRuns")}</h3>
          <ul className="mt-7 grid grid-cols-1 gap-x-6 gap-y-5 min-[360px]:grid-cols-2" aria-label={t("whereLabel")}>
            {PLATFORMS.map((p) => (
              <li key={p.key} className="flex items-start gap-3">
                <Icon name={p.icon} className="mt-px !size-6 text-ink" />
                <span className="flex min-w-0 flex-col items-start gap-1.5">
                  <span className="text-[16px] font-medium leading-tight text-ink">{t(`platforms.${p.key}`)}</span>
                  <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12px] font-medium", p.live ? "lp-chip text-ink ring-1 ring-line" : "bg-accent-soft text-iris-ink dark:text-iris")}>
                    {p.live && <span aria-hidden className="size-1.5 rounded-full bg-success" />}
                    {p.live ? t("available") : t("soon")}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <LearnMore href="/downloads" className="mt-7">{t("download")}</LearnMore>
        </Reveal>
        <Reveal delay={80}>
          <h3 className="display-3">{t("yourApps")}</h3>
          <ul className="mt-7 flex flex-wrap gap-2.5" aria-label={t("appsLabel")}>
            {APPS.map((a) => (
              <li key={a.id} title={t(`apps.${a.id}`)} className="icon-tile size-10 rounded-[12px] bg-mist text-ink">
                <Icon name={a.icon} label={t(`apps.${a.id}`)} className="!size-[18px]" />
              </li>
            ))}
          </ul>
          <LearnMore href="/integrations" className="mt-7">{t("allIntegrations")}</LearnMore>
        </Reveal>
      </div>
    </Section>
  );
}
