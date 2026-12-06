import type { Metadata } from "next";
import type { CSSProperties, ReactNode } from "react";
import { TAVIX_MARK_PATH, TAVIX_MARK_SIZE, TAVIX_HEAD_PATH, TAVIX_TAIL_PATH, TAVIX_WORDMARK_HEIGHT, TAVIX_WORDMARK_WIDTH, TAVIX_X_OFFSET, TavixLogo, TavixMark } from "@vixi/ui/components/brand/logo";
import { Mascot, mascotAlt } from "@vixi/ui/components/brand/mascot";
import { MotionWall } from "@/components/brand/motion-wall";
import { PillLink, PrismGlow, Reveal, Section } from "@/components/marketing";
import { CopyChip } from "@/components/pages/copy-chip";
import { MASCOT_POSES } from "@vixi/ui/lib/brand";
import { cx } from "@vixi/ui/lib/cx";
import type { Translator } from "@vixi/ui/lib/i18n/format";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getT } from "@/lib/i18n/server";
import { getTranslator } from "@/lib/i18n/translate";
import { ScrollStrip } from "@/components/pages/scroll-strip";
import "@/components/pages/pages.css";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "brandPage.meta");
  return pageMetadata({ locale, path: "/brand", title: t("title"), description: t("description") });
}

const KIT = "/brand/tavix-press-kit.zip";

/** Poses shown publicly ("build" wears a hard hat, too cartoonish for the brand). Labels (brandPage.poses.<pose>) hide file names. */
const PUBLIC_POSES = MASCOT_POSES.filter((p) => p !== "build");

/** Section anchors for the local nav (labels: brandPage.nav.<id>). */
const NAV = ["logo", "color", "type", "mascot", "voice", "press"] as const;

const CORE = [
  { name: "Ink", light: "#0B0B10", dark: "#F5F5F7" },
  { name: "Paper", light: "#FFFFFF", dark: "#000000" },
  { name: "Mist", light: "#F5F5F7", dark: "#0F0F13" },
  { name: "Cloud", light: "#FBFBFD", dark: "#16161C" },
  { name: "Line", light: "#E6E6EB", dark: "#26262E" },
  { name: "Muted", light: "#6E6E73", dark: "#A1A1AA" },
  { name: "Iris", light: "#5B4FF5", dark: "#9D90FF" },
] as const;

const PRISM = [
  { name: "Violet", hex: "#8B7CFF" }, { name: "Sky", hex: "#5EC8FF" }, { name: "Mint", hex: "#5FE3B0" }, { name: "Peach", hex: "#FFB38A" },
] as const;

const SEMANTIC = [
  { name: "Success", hex: "#1DB46F" }, { name: "Warning", hex: "#F5A524" }, { name: "Danger", hex: "#E5484D" },
] as const;

const word = (file: string) => <img src={file} alt="" width={210} height={40} className="h-auto w-full max-w-[210px]" />;
const symbol = (file: string) => <img src={file} alt="" width={88} height={88} className="size-[88px]" />;

/** Wordmark downloads: the color lockups first, then the one-color versions and the app icon. */
const LOGO_FILES = [
  { id: "color", file: "/brand/tavix-wordmark-color.svg", tile: "paper" as const, art: word("/brand/tavix-wordmark-color.svg") },
  { id: "colorDark", file: "/brand/tavix-wordmark-color-dark.svg", tile: "ink" as const, art: word("/brand/tavix-wordmark-color-dark.svg") },
  { id: "ink", file: "/brand/tavix-wordmark-ink.svg", tile: "paper" as const, art: word("/brand/tavix-wordmark-ink.svg") },
  { id: "white", file: "/brand/tavix-wordmark-white.svg", tile: "ink" as const, art: word("/brand/tavix-wordmark-white.svg") },
  { id: "red", file: "/brand/tavix-wordmark-red.svg", tile: "paper" as const, art: word("/brand/tavix-wordmark-red.svg") },
  { id: "appIcon", file: "/brand/tavix-app-icon.svg", tile: "mist" as const, art: <img src="/brand/tavix-app-icon.svg" alt="" width={112} height={112} className="size-[112px] drop-shadow-[0_8px_24px_rgba(11,11,16,.18)]" /> },
];

/** The symbol alone (the brand icon): the same five versions. */
const SYMBOL_FILES = [
  { id: "symbol", file: "/brand/tavix-mark-color.svg", tile: "paper" as const },
  { id: "symbolDark", file: "/brand/tavix-mark-color-dark.svg", tile: "ink" as const },
  { id: "symbolInk", file: "/brand/tavix-mark-ink.svg", tile: "paper" as const },
  { id: "symbolWhite", file: "/brand/tavix-mark-white.svg", tile: "ink" as const },
  { id: "symbolRed", file: "/brand/tavix-mark-red.svg", tile: "paper" as const },
].map((f) => ({ ...f, art: symbol(f.file) }));

const tileBg = { paper: "bg-white ring-1 ring-[#E6E6EB]", ink: "bg-[#0B0B10] ring-1 ring-line", mist: "bg-[#F5F5F7]" } as const;

function Download({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} download={(href.split("/").pop() ?? "").replace(/^tavix-/, "vixi-")} className="-my-2 inline-flex items-center gap-1.5 py-2 text-[14px] font-medium text-iris hover:underline hover:underline-offset-2">
      <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10" /></svg>
      {children}
    </a>
  );
}

function SubHead({ title, lead, id }: { title: ReactNode; lead?: ReactNode; id?: string }) {
  return (
    <Reveal className="max-w-[760px]" id={id}>
      <h2 className="display-2">{title}</h2>
      {lead && <p className="lead mt-5">{lead}</p>}
    </Reveal>
  );
}

function Rule({ title, children, ok, t }: { title: string; children: ReactNode; ok: boolean; t: Translator }) {
  return (
    <div className="flex gap-3">
      <span aria-hidden className={cx("mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-white", ok ? "bg-[var(--success)]" : "bg-[var(--danger)]")}>
        <svg viewBox="0 0 12 12" className="size-2.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{ok ? <path d="m2.5 6.3 2.2 2.1 4.8-4.8" /> : <path d="M3 3l6 6M9 3 3 9" />}</svg>
      </span>
      <div>
        <p className="text-[16px] font-semibold tracking-[-0.01em] text-ink"><span className="sr-only">{ok ? t("rules.do") : t("rules.dont")}</span>{title}</p>
        <p className="mt-1 text-[15px] leading-relaxed text-muted">{children}</p>
      </div>
    </div>
  );
}

const wordMask: CSSProperties = { WebkitMaskImage: "url(/brand/tavix-wordmark.svg)", maskImage: "url(/brand/tavix-wordmark.svg)", WebkitMaskRepeat: "no-repeat", maskRepeat: "no-repeat", WebkitMaskSize: "contain", maskSize: "contain", WebkitMaskPosition: "center", maskPosition: "center" };

/** The wordmark with the X pulled away from the V and I (a "don't"). */
function SplitWordmark() {
  return (
    <svg viewBox={`0 0 ${TAVIX_WORDMARK_WIDTH + 480} ${TAVIX_WORDMARK_HEIGHT}`} height={20} fill="currentColor" className="text-ink" aria-hidden>
      <path d={TAVIX_HEAD_PATH} />
      <path transform="translate(480 0)" d={TAVIX_TAIL_PATH} />
      <path transform={`translate(${TAVIX_X_OFFSET + 240} 0)`} d={TAVIX_MARK_PATH} />
    </svg>
  );
}

/** Logo misuse examples (captions: brandPage.logo.donts.<id>). */
const DONTS: Array<{ id: string; art: ReactNode }> = [
  { id: "gradient", art: <span className="block h-[22px] w-[116px]" style={{ ...wordMask, background: "linear-gradient(90deg,#8B7CFF,#5EC8FF,#5FE3B0,#FFB38A)" }} /> },
  { id: "stretch", art: <TavixLogo size={20} className="origin-center scale-x-[1.4] scale-y-[0.8]" /> },
  { id: "rotate", art: <TavixMark size={64} className="rotate-[24deg]" /> },
  { id: "face", art: <span className="relative inline-flex"><TavixMark size={72} /><span className="absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 gap-1"><span className="size-1.5 rounded-full bg-[var(--iris)]" /><span className="size-1.5 rounded-full bg-[var(--iris)]" /></span></span> },
  { id: "contrast", art: <span className="block h-[22px] w-[116px]" style={{ ...wordMask, background: "var(--line)" }} /> },
  { id: "effects", art: <TavixLogo size={22} tone="mono" className="text-iris [filter:drop-shadow(0_4px_0_var(--p-peach))_drop-shadow(0_0_8px_var(--p-sky))]" /> },
  { id: "retype", art: <span aria-hidden dir="ltr" className="font-serif text-[30px] italic leading-none text-ink">Vixi AI</span> },
  { id: "split", art: <SplitWordmark /> },
];

export default async function BrandPage() {
  const tr = await getT();
  const t = tr.sub("brandPage");
  const voice = t.raw<Array<{ rule: string; say: string; not: string }>>("voice.items");
  return (
    <>
      {/* Hero */}
      <section className="relative overflow-hidden bg-paper">
        <div className="container-wide grid items-center gap-8 pb-16 pt-14 sm:pt-20 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)] lg:pb-20 lg:pt-24">
          <div className="animate-rise">
            <h1 className="display-1">{t("hero.title")}</h1>
            <p className="lead mt-6 max-w-[600px]">{t("hero.lead")}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a href={KIT} download className="btn-pill btn-pill-primary btn-pill-lg">{t("hero.download")}</a>
              <PillLink href="#press" variant="secondary" size="lg" chevron>{t("hero.boilerplate")}</PillLink>
            </div>
            <p className="mt-4 text-[13px] text-muted">{t("hero.kitNote")}</p>
          </div>
          <div className="relative mx-auto flex size-[200px] items-center justify-center sm:size-[260px]">
            <PrismGlow size="80%" className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
            <Mascot pose="idea" size={260} priority float className="relative h-auto w-full" sizes="260px" />
          </div>
        </div>
      </section>

      {/* Local nav */}
      <nav aria-label={t("nav.label")} className="sticky top-14 z-30 border-y border-line/70 bg-[var(--header-bg)] backdrop-blur-xl backdrop-saturate-150">
        <ScrollStrip as="ul" className="container-wide flex h-14 scroll-px-4 items-center gap-1">
          {NAV.map((id) => (
            <li key={id} className="shrink-0 snap-center"><a href={`#${id}`} className="flex min-h-11 items-center rounded-full px-4 text-[14px] tracking-[-0.01em] text-ink/70 transition-colors duration-200 ease-out hover:bg-mist hover:text-ink">{t(`nav.${id}`)}</a></li>
          ))}
          <li className="ms-auto shrink-0 ps-3"><a href={KIT} download className="btn-pill btn-pill-primary btn-pill-sm min-h-11">{t("nav.kit")}</a></li>
        </ScrollStrip>
      </nav>

      {/* Logo */}
      <Section id="logo" className="scroll-mt-28">
        <SubHead title={t("logo.title")} lead={t("logo.lead")} />
        <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {LOGO_FILES.map((l, i) => (
            <Reveal key={l.file} index={i} className="flex flex-col">
              <div className={cx("flex aspect-[4/3] items-center justify-center rounded-[24px] px-6", tileBg[l.tile])}>{l.art}</div>
              <div className="mt-4 flex items-start justify-between gap-3 px-1">
                <div>
                  <p className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{t(`logo.files.${l.id}.title`)}</p>
                  <p className="text-[13px] text-muted">{t(`logo.files.${l.id}.note`)}</p>
                </div>
                <Download href={l.file}>SVG</Download>
              </div>
            </Reveal>
          ))}
        </div>
        <p className="mt-6 flex flex-wrap gap-x-5 gap-y-2 px-1 text-[14px] text-muted">
          {t("logo.png")} <Download href="/icon-512.png">{t("logo.px512")}</Download><Download href="/apple-touch-icon.png">{t("logo.px180")}</Download><Download href="/icon-maskable-512.png">{t("logo.maskable")}</Download>
        </p>

        <Reveal className="mt-20 max-w-[760px]" id="symbol">
          <h3 className="display-3">{t("logo.symbolBlock.title")}</h3>
          <p className="mt-2 text-[16px] leading-relaxed text-muted">{t("logo.symbolBlock.body")}</p>
        </Reveal>
        <div className="mt-10 grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-5">
          {SYMBOL_FILES.map((l, i) => (
            <Reveal key={l.file} index={i} className="flex flex-col">
              <div className={cx("flex aspect-square items-center justify-center rounded-[24px]", tileBg[l.tile])}>{l.art}</div>
              <div className="mt-4 flex items-start justify-between gap-3 px-1">
                <div>
                  <p className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{t(`logo.files.${l.id}.title`)}</p>
                  <p className="text-[13px] text-muted">{t(`logo.files.${l.id}.note`)}</p>
                </div>
                <Download href={l.file}>SVG</Download>
              </div>
            </Reveal>
          ))}
        </div>
        <p className="mt-6 flex flex-wrap gap-x-5 gap-y-2 px-1 text-[14px] text-muted">
          {t("logo.avatar")} <Download href="/brand/press/social/tavix-avatar-1024.png">{t("logo.avatarDark")}</Download><Download href="/brand/press/social/tavix-avatar-1024-light.png">{t("logo.avatarLight")}</Download>
        </p>

        <div className="mt-20 grid gap-5 lg:grid-cols-2">
          <Reveal inner className="media-card p-8 sm:p-10">
            <h3 className="display-3">{t("logo.clear.title")}</h3>
            <p className="mt-2 text-[16px] leading-relaxed text-muted">{t.rich("logo.clear.body", { b: (c) => <strong className="font-semibold text-ink">{c}</strong> })}</p>
            <div className="mt-10 flex justify-center">
              <div className="relative p-[20px] [background:repeating-linear-gradient(45deg,color-mix(in_oklab,var(--iris)_10%,transparent)_0_6px,transparent_6px_12px)] outline outline-1 outline-dashed outline-[color-mix(in_oklab,var(--iris)_55%,transparent)] sm:p-[32px]">
                <div className="bg-mist outline outline-1 outline-[color-mix(in_oklab,var(--iris)_40%,transparent)]"><TavixLogo size={40} className="block h-[40px] w-auto sm:h-[64px]" /></div>
                {(["top", "bottom", "left", "right"] as const).map((s) => (
                  <span key={s} aria-hidden className={cx("absolute font-mono text-[12px] font-medium text-iris",
                    s === "top" && "left-1/2 top-[5px] -translate-x-1/2 sm:top-[8px]", s === "bottom" && "bottom-[5px] left-1/2 -translate-x-1/2 sm:bottom-[8px]",
                    s === "left" && "left-[9px] top-1/2 -translate-y-1/2 sm:left-[13px]", s === "right" && "right-[9px] top-1/2 -translate-y-1/2 sm:right-[13px]")}>x</span>
                ))}
              </div>
            </div>
          </Reveal>
          <Reveal index={1} inner className="media-card p-8 sm:p-10">
            <h3 className="display-3">{t("logo.min.title")}</h3>
            <p className="mt-2 text-[16px] leading-relaxed text-muted">{t("logo.min.body")}</p>
            <div className="mt-12 grid grid-cols-2 items-end gap-6 rounded-[20px] bg-paper py-12 ring-1 ring-line">
              <div className="flex flex-col items-center gap-4">
                <div className="flex h-[56px] items-end"><TavixLogo size={14} /></div>
                <span className="text-[13px] font-medium text-muted">{t("logo.min.wordmark")}</span>
              </div>
              <div className="flex flex-col items-center gap-4">
                <div className="flex h-[56px] items-end"><TavixMark size={16} /></div>
                <span className="text-[13px] font-medium text-muted">{t("logo.min.symbol")}</span>
              </div>
            </div>
          </Reveal>
        </div>

        <Reveal className="mt-20"><h3 className="display-3">{t("logo.dontTitle")}</h3></Reveal>
        <ul className="mt-8 grid grid-cols-2 gap-4 md:grid-cols-4">
          {DONTS.map((d, i) => (
            <Reveal as="li" key={d.id} index={i}>
              <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden rounded-[22px] bg-mist">
                {d.art}
                <span aria-hidden className="absolute end-3 top-3 inline-flex size-5 items-center justify-center rounded-full bg-[var(--danger)] text-white">
                  <svg viewBox="0 0 12 12" className="size-2.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M3 3l6 6M9 3 3 9" /></svg>
                </span>
              </div>
              <p className="mt-3 px-0.5 text-[13.5px] leading-snug text-muted">{t(`logo.donts.${d.id}`)}</p>
            </Reveal>
          ))}
        </ul>
      </Section>

      {/* Color */}
      <Section tone="mist" id="color" className="scroll-mt-28">
        <SubHead title={t("color.title")} lead={t("color.lead")} />
        <ul className="mt-14 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-7">
          {CORE.map((c, i) => (
            <Reveal as="li" key={c.name} index={i} className="flex">
              <CopyChip text={c.light} label={t("color.copy", { name: c.name, hex: c.light })} hintClassName="mx-4 mb-4 mt-auto self-start" className="flex w-full flex-col overflow-hidden rounded-[22px] bg-paper ring-1 ring-line transition-shadow hover:shadow-[var(--shadow)]">
                <span className="flex h-[110px] w-full" aria-hidden>
                  <span className="flex-1" style={{ background: c.light, boxShadow: c.name === "Paper" || c.name === "Cloud" ? "inset 0 -1px 0 #E6E6EB" : undefined }} />
                  <span className="w-[28%]" style={{ background: c.dark }} />
                </span>
                <span className="block px-4 pt-3.5">
                  <span className="block text-[15px] font-semibold tracking-[-0.01em] text-ink">{c.name}</span>
                  <span className="mt-0.5 block font-mono text-[12.5px] text-muted" dir="ltr">{c.light}</span>
                  <span className="block font-mono text-[11.5px] text-muted">{t("color.dark", { hex: c.dark })}</span>
                  <span className="mb-3 mt-1.5 block text-[12.5px] leading-snug text-muted">{t(`color.use.${c.name.toLowerCase()}`)}</span>
                </span>
              </CopyChip>
            </Reveal>
          ))}
        </ul>

        <div className="mt-20 grid gap-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          <Reveal inner className="rounded-[clamp(24px,2.6vw,34px)] bg-paper p-8 ring-1 ring-line sm:p-10">
            <h3 className="display-3">{t("color.prism.title")}</h3>
            <p className="mt-2 text-[16px] leading-relaxed text-muted">{t("color.prism.body")}</p>
            <div className="mt-8 h-16 rounded-2xl" style={{ background: "var(--prism)" }} aria-hidden />
            <ul className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {PRISM.map((p) => (
                <li key={p.name}>
                  <CopyChip text={p.hex} label={t("color.copy", { name: p.name, hex: p.hex })} hintClassName="sr-only" className="flex w-full items-center gap-3 rounded-2xl bg-mist p-2.5 pe-3 transition-colors hover:bg-[color-mix(in_oklab,var(--mist)_92%,var(--ink))]">
                    <span aria-hidden className="size-9 shrink-0 rounded-xl" style={{ background: p.hex }} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] font-semibold text-ink">{p.name}</span>
                      <span className="block font-mono text-[12px] text-muted">{p.hex}</span>
                    </span>
                  </CopyChip>
                </li>
              ))}
            </ul>
            <p className="mt-8 text-[13px] font-semibold uppercase tracking-[0.06em] text-muted">{t("color.semantic")}</p>
            <ul className="mt-3 flex flex-wrap gap-3">
              {SEMANTIC.map((s) => (
                <li key={s.name}>
                  <CopyChip text={s.hex} label={t("color.copy", { name: s.name, hex: s.hex })} hintClassName="sr-only" className="flex items-center gap-2.5 rounded-full bg-mist py-1.5 ps-1.5 pe-3 transition-colors hover:bg-[color-mix(in_oklab,var(--mist)_92%,var(--ink))]">
                    <span aria-hidden className="size-6 rounded-full" style={{ background: s.hex }} />
                    <span className="text-[13.5px] font-medium text-ink">{s.name}</span>
                    <span className="font-mono text-[12px] text-muted">{s.hex}</span>
                  </CopyChip>
                </li>
              ))}
            </ul>
          </Reveal>
          <Reveal index={1} inner className="rounded-[clamp(24px,2.6vw,34px)] bg-paper p-8 ring-1 ring-line sm:p-10">
            <h3 className="display-3">{t("color.how.title")}</h3>
            <div className="mt-6 space-y-6">
              <div>
                <span className="prism-line prism-line-2 w-full rounded-full" aria-hidden />
                <p className="mt-3 text-[14.5px] text-muted">{t("color.how.hairline")}</p>
              </div>
              <div className="relative flex h-24 items-center justify-center overflow-hidden rounded-2xl bg-mist">
                <PrismGlow size={140} blur={36} className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
                <Mascot pose="hello2" size={84} className="relative" alt="" />
              </div>
              <p className="-mt-3 text-[14.5px] text-muted">{t("color.how.halo")}</p>
              <p className="font-display text-[34px] font-semibold leading-none tracking-[-0.035em] text-ink">{t("color.how.sample")}</p>
              <p className="-mt-3 text-[14.5px] text-muted">{t("color.how.solid")}</p>
              <Rule t={t} ok={false} title={t("color.how.noText.title")}>{t("color.how.noText.body")}</Rule>
              <Rule t={t} ok={false} title={t("color.how.noFill.title")}>{t("color.how.noFill.body")}</Rule>
            </div>
          </Reveal>
        </div>
      </Section>

      {/* Type */}
      <Section id="type" className="scroll-mt-28">
        <SubHead title={t("type.title")} lead={t("type.lead")} />
        <div className="mt-14 grid gap-5 lg:grid-cols-2">
          <Reveal inner className="media-card flex flex-col p-8 sm:p-10">
            <div className="flex items-baseline justify-between gap-4">
              <p className="text-[15px] font-semibold text-ink">Inter Tight</p>
              <p className="text-[13px] text-muted">{t("type.display.spec")}</p>
            </div>
            <p aria-hidden className="mt-8 font-display text-[clamp(120px,16vw,200px)] font-semibold leading-[0.9] tracking-[-0.05em] text-ink">Aa</p>
            <div className="mt-10 space-y-4 border-t border-line pt-8">
              <p className="font-display text-[clamp(40px,4.4vw,56px)] font-semibold leading-[1.04] tracking-[-0.04em] text-ink">{t("type.display.sample1")}</p>
              <p className="font-display text-[28px] font-semibold leading-tight tracking-[-0.025em] text-ink">{t("type.display.sample2")}</p>
              <p className="font-display text-[15px] font-semibold tracking-[-0.005em] text-iris">{t("type.display.eyebrow")}</p>
            </div>
          </Reveal>
          <Reveal index={1} inner className="media-card flex flex-col p-8 sm:p-10">
            <div className="flex items-baseline justify-between gap-4">
              <p className="text-[15px] font-semibold text-ink">Inter</p>
              <p className="text-[13px] text-muted">{t("type.text.spec")}</p>
            </div>
            <p aria-hidden className="mt-8 font-sans text-[clamp(120px,16vw,200px)] font-normal leading-[0.9] tracking-[-0.04em] text-ink">Aa</p>
            <div className="mt-10 space-y-4 border-t border-line pt-8">
              <p className="text-[21px] leading-[1.42] tracking-[-0.012em] text-muted">{t("type.text.lead")}</p>
              <p className="text-[17px] leading-[1.5] text-ink">{t("type.text.body")}</p>
              <p className="font-mono text-[14px] text-muted">{t("type.text.mono")}</p>
            </div>
          </Reveal>
        </div>
      </Section>

      {/* Mascot */}
      <Section tone="mist" id="mascot" className="scroll-mt-28">
        <SubHead title={t("mascot.title")} lead={t("mascot.lead")} />
        <ul className="mt-14 grid grid-cols-3 gap-3 sm:grid-cols-4 sm:gap-4 lg:grid-cols-5">
          {PUBLIC_POSES.map((p) => (
            <li key={p}>
              <a href={`/brand/press/mascot/vixi-${p}.png`} download className="pose-tile group flex flex-col items-center rounded-[22px] bg-paper px-2 pb-3 pt-4 ring-1 ring-line transition-shadow hover:shadow-[var(--shadow)] sm:pb-4" aria-label={t("mascot.download", { name: mascotAlt(tr, p) })}>
                <Mascot pose={p} size={160} alt="" className="h-auto w-full max-w-[160px]" sizes="(min-width: 1024px) 160px, 30vw" />
                <span className="mt-1 text-[13px] font-medium text-muted group-hover:text-ink">{t(`poses.${p}`)}</span>
              </a>
            </li>
          ))}
        </ul>
        <div className="mt-16 grid gap-10 rounded-[clamp(24px,2.6vw,34px)] bg-paper p-8 ring-1 ring-line sm:p-10 md:grid-cols-2">
          <div className="space-y-6">
            {t.raw<Array<{ title: string; body: string }>>("mascot.dos").map((r) => <Rule key={r.title} t={t} ok title={r.title}>{r.body}</Rule>)}
          </div>
          <div className="space-y-6">
            {t.raw<Array<{ title: string; body: string }>>("mascot.donts").map((r) => <Rule key={r.title} t={t} ok={false} title={r.title}>{r.body}</Rule>)}
          </div>
        </div>
      </Section>

      {/* Motion */}
      <Section id="motion" className="scroll-mt-28">
        <SubHead title={t("motion.title")} lead={t("motion.lead")} />
        <MotionWall />
      </Section>

      {/* Voice */}
      <Section id="voice" className="scroll-mt-28">
        <SubHead title={t("voice.title")} lead={t("voice.lead")} />
        <div className="mt-14 divide-y divide-line border-y border-line">
          {voice.map((v, i) => (
            <Reveal key={v.rule} index={i} className="grid gap-4 py-8 md:grid-cols-[220px_1fr_1fr] md:gap-10">
              <p className="font-display text-[19px] font-semibold tracking-[-0.016em] text-ink">{v.rule}</p>
              <p className="flex gap-3 text-[16px] leading-relaxed text-ink"><span className="mt-[3px] shrink-0 text-[12px] font-semibold uppercase tracking-[0.06em] text-[color-mix(in_oklab,var(--success)_62%,var(--ink))]">{t("voice.say")}</span>{v.say}</p>
              <p className="flex gap-3 text-[16px] leading-relaxed text-muted"><span className="mt-[3px] shrink-0 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--danger-text)]">{t("voice.not")}</span><span className="line-through decoration-[color-mix(in_oklab,var(--danger)_45%,transparent)]">{v.not}</span></p>
            </Reveal>
          ))}
        </div>
      </Section>

      {/* Press */}
      <Section tone="mist" id="press" className="scroll-mt-28">
        <SubHead title={t("press.title")} lead={t("press.lead")} />
        <div className="mt-14 grid gap-5 lg:grid-cols-3">
          {(["tagline", "oneLiner", "boilerplate"] as const).map((id) => [id, t(`press.${id}`), tr(`brand.${id}`)] as const).map(([id, k, v], i) => (
            <Reveal key={id} index={i} inner className="flex flex-col rounded-[28px] bg-paper p-7 ring-1 ring-line sm:p-8">
              <div className="flex items-center justify-between gap-3">
                <p className="text-[13px] font-semibold uppercase tracking-[0.06em] text-muted">{k}</p>
                <CopyChip text={v} label={t("press.copy", { what: k })} className="rounded-full" />
              </div>
              <p className={cx("mt-5 text-ink", id === "tagline" ? "font-display text-[28px] font-semibold leading-tight tracking-[-0.025em]" : "text-[16.5px] leading-relaxed")}>{v}</p>
            </Reveal>
          ))}
        </div>
        <Reveal inner className="relative mt-16 overflow-hidden rounded-[clamp(24px,2.6vw,34px)] bg-paper px-8 ring-1 ring-line py-12 text-center sm:px-12 sm:py-16" data-theme="dark">
          <div className="relative flex flex-col items-center">
            <h3 className="display-2 text-ink">{t("kit.title")}</h3>
            <p className="lead mt-4 max-w-[560px]">{t("kit.lead")}</p>
            <a href={KIT} download className="btn-pill btn-pill-primary btn-pill-lg mt-8">{t("kit.download")}</a>
            <p className="mt-6 text-[14px] text-muted">{t("kit.contact")}</p>
          </div>
        </Reveal>
      </Section>
    </>
  );
}
