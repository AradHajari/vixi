import type { Metadata } from "next";
import { headers } from "next/headers";
import { installOrigin } from "@/lib/install-origin";
import { detectOs } from "@/lib/detect-os";
import Link from "@vixi/ui/components/i18n/link";
import type { ReactNode } from "react";
import { Mascot } from "@vixi/ui/components/brand/mascot";
import { ChromeSetupSteps, SafariSetupSteps } from "@vixi/ui/components/browser-setup";
import { CopyButton } from "@vixi/ui/components/copy-button";
import { WorkStrip } from "@/components/pages/work-strip";
import { PrismGlow, Reveal } from "@/components/marketing";
import { Badge, type BadgeTone } from "@/components/pages/badge";
import { OpenSource } from "@/components/docs/open-source";
import { runtimeConfig } from "@vixi/ui/lib/env";
import { FILES } from "@vixi/ui/lib/downloads";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getLocale, getT } from "@/lib/i18n/server";
import { downloadSizes, formatSize } from "@/lib/download-sizes";
import { getTranslator } from "@/lib/i18n/translate";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "downloads.meta");
  return pageMetadata({ locale, path: "/downloads", title: t("title"), description: t("description") });
}

const I = {
  phone: <><rect x="7" y="2.8" width="10" height="18.4" rx="2.6" /><path d="M10.8 18.2h2.4" /></>,
  android: <><rect x="6" y="3.2" width="12" height="17.6" rx="2.4" /><path d="M9.5 6h5" /><circle cx="12" cy="17.6" r=".8" fill="currentColor" /></>,
  laptop: <><rect x="4.5" y="5" width="15" height="10.5" rx="1.6" /><path d="M2.5 18.5h19" /></>,
  windows: <><rect x="3.5" y="4.5" width="17" height="13" rx="2" /><path d="M12 4.5v13M3.5 11h17M8.5 20.5h7" /></>,
  terminal: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.4" /><path d="m7.5 9.5 2.6 2.3-2.6 2.3M12.5 14.5h4" /></>,
  chrome: <><circle cx="12" cy="12" r="8.3" /><circle cx="12" cy="12" r="3.3" /><path d="M12 8.7h7.6M9.1 13.6 5.3 7.1M14.9 13.6l-3.8 6.6" /></>,
  compass: <><circle cx="12" cy="12" r="8.3" /><path d="m15.6 8.4-2.2 5-5 2.2 2.2-5z" /></>,
  globe: <><circle cx="12" cy="12" r="8.3" /><path d="M3.7 12h16.6M12 3.7c2.3 2.2 3.4 5 3.4 8.3s-1.1 6.1-3.4 8.3c-2.3-2.2-3.4-5-3.4-8.3S9.7 5.9 12 3.7z" /></>,
};

export default async function Downloads() {
  const h = await headers(); // request-time: env + host are read per request
  const { webUrl } = runtimeConfig();
  const origin = installOrigin({ webUrl, host: h.get("x-forwarded-host") ?? h.get("host"), proto: h.get("x-forwarded-proto") });
  const t = await getT("downloads");
  const locale = await getLocale();
  const bytes = await downloadSizes(origin, { mac: FILES.mac, windows: FILES.windows, linux: FILES.linux, linuxDeb: FILES.linuxDeb, android: FILES.android });
  const size = (k: keyof typeof bytes) => formatSize(bytes[k], locale);
  /** "Download · 120 MB" when the size is known. */
  const withSize = (label: string, k: keyof typeof bytes) => (size(k) ? `${label} · ${size(k)}` : label);
  // One obvious next step: the visitor's own system first (iPhone has no app yet, so it and unknown systems get only the web app).
  const os = detectOs(h.get("user-agent"));
  const primary = os === "mac" ? { href: FILES.mac, label: withSize(`${t("computer.download")} · macOS`, "mac"), attrs: { download: true } }
    : os === "windows" ? { href: FILES.windows, label: withSize(`${t("computer.download")} · Windows`, "windows"), attrs: { download: true } }
    : os === "linux" ? { href: FILES.linux, label: withSize(`${t("computer.download")} · Linux`, "linux"), attrs: { download: true } }
    : os === "android" ? { href: FILES.android, label: withSize(t("phone.apk"), "android"), attrs: { download: "Vixi-AI.apk" } }
    : null;
  const install = `curl -fsSL https://tavix.dev/install.sh | bash\nhermes setup`;
  return (
    <>
      <section className="relative overflow-hidden bg-paper">
        <div className="container-text flex flex-col items-center pb-12 pt-14 text-center sm:pt-20 lg:pb-16">
          <div className="relative flex size-[150px] items-center justify-center sm:size-[180px]">
            <PrismGlow size="82%" className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
            <Mascot pose="devices" size={180} priority float className="relative h-auto w-full" sizes="180px" />
          </div>
          <h1 className="display-1 mt-4 animate-rise">{t("title")}</h1>
          <p className="lead mt-6 max-w-[620px] animate-rise">{t("lead")}</p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3 animate-rise" data-testid="downloads-primary">
            {primary && <a href={primary.href} className="btn-pill btn-pill-primary btn-pill-lg" data-testid="download-primary" {...primary.attrs}>{primary.label}</a>}
            <Link href="https://app.tavix.dev" className={primary ? "btn-pill btn-pill-secondary btn-pill-lg" : "btn-pill btn-pill-primary btn-pill-lg"} data-testid="download-open-web">{t("web.open")}</Link>
          </div>
        </div>
      </section>

      <div className="bg-paper pb-24 lg:pb-32">
        <div className="container-wide space-y-16 lg:space-y-20">
          <Group title={t("web.title")} lead={t("web.lead")}>
            <div className="grid gap-4 md:grid-cols-2">
              <Platform icon={I.globe} name={t("web.name")} detail={t("web.detail")} action={<Link href="https://app.tavix.dev" className="btn-pill btn-pill-primary">{t("web.open")}</Link>} />
            </div>
          </Group>

          <Group title={t("phone.title")} lead={t("phone.lead")}>
            <div className="grid gap-4 md:grid-cols-2">
              <Platform icon={I.phone} name="iPhone" detail={t("phone.iphone")} tone="soon" />
              <Platform
                icon={I.android} name="Android" title={t("phone.androidTitle")}
                detail={t("phone.android")}
                action={<a href={FILES.android} className="btn-pill btn-pill-primary" download="Vixi-AI.apk" data-testid="download-android">{withSize(t("phone.apk"), "android")}</a>}
              />
            </div>
          </Group>

          <Group title={t("computer.title")} lead={t("computer.lead")}>
            <div className="grid gap-4 md:grid-cols-3">
              <Platform icon={I.laptop} name="macOS" detail={t("computer.mac")} action={<a href={FILES.mac} className="btn-pill btn-pill-primary" download data-testid="download-mac">{withSize(t("computer.download"), "mac")}</a>} />
              <Platform icon={I.windows} name="Windows" detail={t("computer.windows")} action={<a href={FILES.windows} className="btn-pill btn-pill-primary" download data-testid="download-windows">{withSize(t("computer.download"), "windows")}</a>} />
              <Platform icon={I.terminal} name="Linux" detail={t("computer.linux")} action={<a href={FILES.linux} className="btn-pill btn-pill-primary" download data-testid="download-linux-appimage">{withSize(t("computer.download"), "linux")}</a>} secondary={<a href={FILES.linuxDeb} className="text-[14.5px] text-iris underline underline-offset-2" download data-testid="download-linux-deb">{withSize(t("computer.debAlso"), "linuxDeb")}</a>} />
            </div>
            {/* Servers without a screen: the only place a terminal command is shown, collapsed by default. */}
            <details id="command-line" className="group mt-4 scroll-mt-24 overflow-hidden rounded-[28px] bg-mist p-6 sm:p-8" data-testid="downloads-server-cli">
              <summary className="cursor-pointer font-display text-[17px] font-semibold tracking-[-0.014em] text-ink">{t("computer.serverTitle")}</summary>
              <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-display text-[20px] font-semibold tracking-[-0.018em] text-ink">{t("computer.installTitle")}</h3>
                  <p className="mt-1 text-[14.5px] text-muted">{t("computer.installLine")}</p>
                </div>
                <CopyButton text={install} label={t("computer.copy")} className="btn-pill btn-pill-secondary !bg-paper" />
              </div>
              <pre dir="ltr" className="mt-5 overflow-x-auto rounded-[18px] bg-[#0B0B10] p-5 font-mono text-[13.5px] leading-[1.7] text-[#E6E6EB]"><code>{install}</code></pre>
              <p className="mt-4 text-[14.5px] leading-relaxed text-muted">
                {t.rich("computer.login", {
                  cmd: (c) => <code className="rounded-md bg-paper px-1.5 py-0.5 font-mono text-[13px] text-ink">{c}</code>,
                  link: (c) => <Link href="/docs/getting-started" className="text-iris underline underline-offset-2">{c}</Link>,
                })}
              </p>
            </details>
          </Group>

          <Group title={t("browser.title")} lead={t("browser.lead")}>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <section id="chrome" aria-label={t("browser.chromeTitle")} data-testid="downloads-chrome" className="icon-host min-w-0 scroll-mt-24 rounded-[24px] bg-mist p-6 sm:p-7">
                <svg viewBox="0 0 24 24" className="icon-glyph size-8 text-ink" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{I.chrome}</svg>
                <h3 className="mt-6 text-[19px] font-semibold tracking-[-0.014em] text-ink sm:mt-8">{t("browser.chromeTitle")}</h3>
                <p className="mt-1 text-[14.5px] leading-snug text-muted">{t("browser.chromeDetail")}</p>
                <div className="mt-6"><ChromeSetupSteps site /></div>
              </section>
              <section id="safari" aria-label={t("browser.safariTitle")} data-testid="downloads-safari" className="icon-host min-w-0 scroll-mt-24 rounded-[24px] bg-mist p-6 sm:p-7">
                <svg viewBox="0 0 24 24" className="icon-glyph size-8 text-ink" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{I.compass}</svg>
                <h3 className="mt-6 text-[19px] font-semibold tracking-[-0.014em] text-ink sm:mt-8">{t("browser.safariTitle")}</h3>
                <p className="mt-1 text-[14.5px] leading-snug text-muted">{t("browser.safariDetail")}</p>
                <div className="mt-6"><SafariSetupSteps origin={origin} site /></div>
              </section>
            </div>
          </Group>
        </div>
      </div>
      <OpenSource images />
      <WorkStrip variant="downloads" />
    </>
  );
}

function Group({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <div>
      <Reveal className="mb-7 max-w-[640px]">
        <h2 className="font-display text-[clamp(28px,3vw,40px)] font-semibold leading-[1.1] tracking-[-0.028em] text-ink">{title}</h2>
        <p className="mt-3 text-[17px] leading-relaxed text-muted">{lead}</p>
      </Reveal>
      {children}
    </div>
  );
}

function Platform({ icon, name, title, detail, tone, action, secondary }: { icon: ReactNode; name: string; title?: string; detail: string; tone?: BadgeTone; action?: ReactNode; secondary?: ReactNode }) {
  return (
    <section aria-label={name} className="icon-host flex h-full flex-col rounded-[24px] bg-mist p-6 sm:p-7">
      <div className="flex items-start justify-between gap-4">
        <svg viewBox="0 0 24 24" className="icon-glyph size-8 text-ink" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{icon}</svg>
        {tone && <Badge tone={tone} />}
      </div>
      <h3 className="mt-6 text-[19px] font-semibold tracking-[-0.014em] text-ink sm:mt-8">{title ?? name}</h3>
      <p className="mt-1 text-[14.5px] leading-snug text-muted">{detail}</p>
      {action && <div className="mt-6">{action}</div>}
      {secondary && <div className="mt-3">{secondary}</div>}
    </section>
  );
}
