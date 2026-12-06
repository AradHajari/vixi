import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Reveal } from "@/components/marketing/reveal";
import { PillLink, Section } from "@/components/marketing/section";
import { Mascot, POSES, PrismGlow } from "@/components/brand/mascot";
import { Logo, Mark } from "@/components/brand/logo";
import { CopyButton } from "@/components/pages/copy-button";
import { Glyph } from "@/components/pages/glyphs";
import { JsonLd, breadcrumbLd } from "@/components/site/json-ld";
import { pageMetadata } from "@/lib/metadata";
import { cx } from "@/lib/cx";
import { SUPPORT_EMAIL } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pages.brand.meta");
  return pageMetadata({ path: "/brand", title: t("title"), description: t("description") });
}

/** Brand tokens, read at build time from vixi/brand/tokens.json (the one source for every Vixi surface). */
type Tokens = {
  color: {
    logoInk: string; logoStar: string;
    light: Record<string, string>; dark: Record<string, string>;
    semantic: { success: string; warn: string; danger: string };
    prism: string[];
  };
  type: { mono: string };
};
const tokens = JSON.parse(readFileSync(path.join(process.cwd(), "..", "brand", "tokens.json"), "utf8")) as Tokens;

type LogoFile = { file: string; name: string; note: string; bg: "light" | "dark" | "mist" };
const SWATCHES = ["ink", "paper", "mist", "cloud", "line", "muted", "accent"] as const;

const tileBg = (bg: LogoFile["bg"]) =>
  bg === "dark" ? "bg-[#0B0B10]" : bg === "mist" ? "bg-[#F5F5F7]" : "bg-white ring-1 ring-inset ring-line";

const h2 = "font-display text-[clamp(40px,5vw,64px)] font-semibold leading-[1.04] tracking-[-0.04em] text-ink";
const h3 = "font-display text-[clamp(24px,2.3vw,28px)] font-semibold tracking-[-0.025em] text-ink";

export default async function BrandPage() {
  const t = await getTranslations("pages.brand");
  const wordmarks = t.raw("logo.wordmarks") as LogoFile[];
  const symbols = t.raw("logo.symbols") as LogoFile[];
  const donts = t.raw("logo.donts") as string[];
  const prismNames = t.raw("color.prismNames") as string[];
  const mascotDos = t.raw("mascot.dos") as Array<{ title: string; body: string }>;
  const mascotDonts = t.raw("mascot.donts") as Array<{ title: string; body: string }>;
  const voice = t.raw("voice.rows") as Array<{ rule: string; say: string; not: string }>;
  const copy = { label: t("copy"), copied: t("copied") };
  const nav = ["logo", "color", "type", "mascot", "voice", "press"] as const;

  const dl = (f: LogoFile) => (
    <a href={`/brand/logo/${f.file}.svg`} download className="inline-flex items-center gap-1 text-[14px] font-medium text-iris hover:underline" aria-label={t("logo.downloadLabel", { name: f.name })}>
      <Glyph name="download" className="size-3.5" />
      {t("logo.download")}
    </a>
  );

  const dontVisual = (i: number) => {
    const wm = "/brand/logo/vixi-wordmark-color.svg";
    switch (i) {
      case 0:
        return <span aria-hidden className="block h-7 w-[87px]" style={{ background: `linear-gradient(90deg, ${tokens.color.prism.join(", ")})`, mask: `url(${wm}) center/contain no-repeat`, WebkitMask: `url(${wm}) center/contain no-repeat` }} />;
      case 1:
        return <span className="inline-block scale-x-[1.35] scale-y-[0.55]"><Logo size={28} /></span>;
      case 2:
        return <span className="inline-block rotate-[24deg]"><Mark size={56} /></span>;
      case 3:
        return <span style={{ ["--logo-star" as string]: tokens.color.prism[0] }}><Mark size={56} /></span>;
      case 4:
        return <span className="opacity-[0.14]"><Logo size={28} /></span>;
      case 5:
        return <span className="inline-block [filter:drop-shadow(0_0_6px_#5B4FF5)_drop-shadow(2px_3px_0_#5EC8FF)]"><Logo size={28} /></span>;
      case 6:
        return <span className="font-serif text-[30px] italic text-[#0B0B10]">Vixi AI</span>;
      default:
        return (
          <span className="flex items-center gap-4 font-display text-[28px] font-black leading-none tracking-[0.02em] text-[#0B0B10]">
            VI <Mark size={22} /> I
          </span>
        );
    }
  };

  return (
    <>
      <JsonLd data={breadcrumbLd([{ name: "Vixi AI", path: "/" }, { name: t("meta.title"), path: "/brand" }])} />

      {/* Hero */}
      <section className="relative overflow-hidden bg-paper">
        <div className="container-wide grid items-center gap-10 pb-16 pt-14 sm:pt-20 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,0.6fr)] lg:pb-20 lg:pt-24">
          <div>
            <h1 className="display-1 text-balance animate-rise">{t("hero.title")}</h1>
            <p className="lead mt-6 max-w-[600px] animate-rise">{t("hero.lead")}</p>
            <div className="mt-9 flex flex-wrap gap-3 animate-rise">
              <a href="/brand/logo/vixi-wordmark-color.svg" download className="btn-pill btn-pill-primary btn-pill-lg">{t("hero.primary")}</a>
              <PillLink href="#press" variant="secondary" size="lg" chevron>{t("hero.secondary")}</PillLink>
            </div>
            <p className="mt-4 text-[14px] text-muted">{t("hero.note")}</p>
          </div>
          <div className="relative mx-auto flex size-[220px] items-center justify-center sm:size-[300px] lg:size-[340px]">
            <PrismGlow size={320} className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
            <Mascot pose="idea" size={340} priority float className="relative h-auto w-full" />
          </div>
        </div>
      </section>

      {/* Sub navigation */}
      <nav aria-label={t("nav.label")} className="sticky top-14 z-20 border-y border-line bg-paper/85 backdrop-blur-xl">
        <ul className="container-wide no-scrollbar flex h-14 items-center gap-1 overflow-x-auto">
          {nav.map((id) => (
            <li key={id}><a href={`#${id}`} className="block rounded-full px-4 py-2 text-[14.5px] text-ink/80 transition-colors hover:bg-mist hover:text-ink">{t(`nav.${id}`)}</a></li>
          ))}
        </ul>
      </nav>

      {/* Logo */}
      <Section id="logo" className="scroll-mt-28">
        <Reveal className="max-w-[780px]">
          <h2 className={h2}>{t("logo.title")}</h2>
          <p className="lead mt-6">{t("logo.lead")}</p>
        </Reveal>
        <ul className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {wordmarks.map((f, i) => (
            <Reveal as="li" key={f.file} index={i % 3}>
              <div className={cx("flex aspect-[4/3] items-center justify-center rounded-[24px]", tileBg(f.bg))}>
                {/* eslint-disable-next-line @next/next/no-img-element -- static SVG brand asset */}
                <img src={`/brand/logo/${f.file}.svg`} alt={f.name} className={f.file === "vixi-app-icon" ? "size-28 rounded-[26px] shadow-[0_12px_30px_-12px_rgba(0,0,0,0.35)]" : "h-auto w-[54%]"} />
              </div>
              <div className="mt-3 flex items-start justify-between gap-3 px-1">
                <div>
                  <p className="text-[15px] font-semibold text-ink">{f.name}</p>
                  <p className="text-[13.5px] text-muted">{f.note}</p>
                </div>
                {dl(f)}
              </div>
            </Reveal>
          ))}
        </ul>

        <Reveal className="mt-20 max-w-[760px]">
          <h3 className={h3}>{t("logo.symbolTitle")}</h3>
          <p className="mt-3 text-[17px] leading-relaxed text-muted">{t("logo.symbolLead")}</p>
        </Reveal>
        <ul className="mt-10 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {symbols.map((f, i) => (
            <Reveal as="li" key={f.file} index={i % 5}>
              <div className={cx("flex aspect-square items-center justify-center rounded-[24px]", tileBg(f.bg))}>
                {/* eslint-disable-next-line @next/next/no-img-element -- static SVG brand asset */}
                <img src={`/brand/logo/${f.file}.svg`} alt={f.name} className="size-[40%]" />
              </div>
              <div className="mt-3 flex items-start justify-between gap-2 px-1">
                <div className="min-w-0">
                  <p className="text-[14.5px] font-semibold text-ink">{f.name}</p>
                  <p className="text-[13px] text-muted">{f.note}</p>
                </div>
                {dl(f)}
              </div>
            </Reveal>
          ))}
        </ul>

        <div className="mt-20 grid gap-5 md:grid-cols-2">
          <Reveal inner className="lp-card-mist p-8 sm:p-10">
            <h3 className={h3}>{t("logo.space.title")}</h3>
            <p className="mt-3 text-[16px] leading-relaxed text-muted">{t("logo.space.body")}</p>
            <div className="mt-10 flex justify-center">
              <div className="relative border border-dashed border-iris/60 bg-[repeating-linear-gradient(135deg,rgba(91,79,245,0.08)_0_6px,transparent_6px_12px)] p-[18px]">
                <div className="bg-white p-0.5 ring-1 ring-iris/50 [--logo-ink:#0B0B10] [--logo-star:#EF4036]"><Logo size={60} /></div>
                <span aria-hidden className="absolute left-1/2 top-0.5 -translate-x-1/2 text-[11px] text-iris">x</span>
                <span aria-hidden className="absolute bottom-0.5 left-1/2 -translate-x-1/2 text-[11px] text-iris">x</span>
                <span aria-hidden className="absolute left-1.5 top-1/2 -translate-y-1/2 text-[11px] text-iris">x</span>
                <span aria-hidden className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px] text-iris">x</span>
              </div>
            </div>
          </Reveal>
          <Reveal index={1} inner className="lp-card-mist p-8 sm:p-10">
            <h3 className={h3}>{t("logo.min.title")}</h3>
            <p className="mt-3 text-[16px] leading-relaxed text-muted">{t("logo.min.body")}</p>
            <div className="mt-8 flex items-center justify-around rounded-[20px] bg-white py-10 ring-1 ring-line [--logo-ink:#0B0B10] [--logo-star:#EF4036]">
              <div className="flex flex-col items-center gap-3"><Logo size={14} /><span className="text-[13px] text-[#6E6E73]">{t("logo.min.wordmark")}</span></div>
              <div className="flex flex-col items-center gap-3"><Mark size={16} /><span className="text-[13px] text-[#6E6E73]">{t("logo.min.symbol")}</span></div>
            </div>
          </Reveal>
        </div>

        <h3 className={cx(h3, "mt-20")}>{t("logo.dontTitle")}</h3>
        <ul className="mt-8 grid grid-cols-2 gap-4 lg:grid-cols-4">
          {donts.map((d, i) => (
            <li key={d}>
              <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden rounded-[22px] bg-[#F5F5F7] [--logo-ink:#0B0B10] [--logo-star:#EF4036]">
                <span aria-hidden className="absolute end-3 top-3 grid size-5 place-items-center rounded-full bg-danger text-white"><Glyph name="x" className="size-3" /></span>
                <span aria-hidden className="flex items-center justify-center">{dontVisual(i)}</span>
              </div>
              <p className="mt-2.5 px-0.5 text-[13.5px] leading-snug text-muted">{d}</p>
            </li>
          ))}
        </ul>
      </Section>

      {/* Color */}
      <Section tone="mist" id="color" className="scroll-mt-28">
        <Reveal className="max-w-[780px]">
          <h2 className={h2}>{t("color.title")}</h2>
          <p className="lead mt-6">{t("color.lead")}</p>
        </Reveal>
        <ul className="mt-14 grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-7">
          {SWATCHES.map((k) => {
            const light = tokens.color.light[k] ?? "";
            const dark = tokens.color.dark[k] ?? "";
            const darkVal = k === "accent" ? tokens.color.dark.accentInk ?? dark : dark;
            return (
              <li key={k} className="overflow-hidden rounded-[22px] bg-paper ring-1 ring-line">
                <div aria-hidden className="flex h-24">
                  <span className="flex-[1.4]" style={{ background: light }} />
                  <span className="flex-1" style={{ background: darkVal }} />
                </div>
                <div className="p-4">
                  <p className="text-[15px] font-semibold text-ink">{t(`color.names.${k}`)}</p>
                  <p className="mt-1 font-mono text-[12.5px] text-muted">{light}</p>
                  <p className="font-mono text-[12.5px] text-muted">{t("color.dark")} {darkVal}</p>
                  <p className="mt-2 text-[13px] leading-snug text-muted">{t(`color.uses.${k}`)}</p>
                  <CopyButton value={light} {...copy} srLabel={t("copyLabel", { name: t(`color.names.${k}`) })} className="mt-3" />
                </div>
              </li>
            );
          })}
        </ul>

        <div className="mt-8 grid gap-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          <Reveal inner className="lp-card p-8 sm:p-10">
            <h3 className={h3}>{t("color.prismTitle")}</h3>
            <p className="mt-3 text-[16px] leading-relaxed text-muted">{t("color.prismBody")}</p>
            <div aria-hidden className="mt-7 h-14 rounded-[18px]" style={{ background: `linear-gradient(90deg, ${tokens.color.prism.join(", ")})` }} />
            <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {tokens.color.prism.map((hex, i) => (
                <li key={hex} className="flex items-center gap-3 rounded-[16px] bg-mist p-3">
                  <span aria-hidden className="size-8 shrink-0 rounded-[10px]" style={{ background: hex }} />
                  <span><span className="block text-[14px] font-semibold text-ink">{prismNames[i]}</span><span className="font-mono text-[12px] text-muted">{hex}</span></span>
                </li>
              ))}
            </ul>
            <p className="mt-8 text-[13px] font-medium uppercase tracking-[0.08em] text-muted">{t("color.semanticTitle")}</p>
            <ul className="mt-3 flex flex-wrap gap-3">
              {(["success", "warn", "danger"] as const).map((k) => (
                <li key={k} className="flex items-center gap-2 rounded-full bg-mist py-1.5 pe-3 ps-1.5">
                  <span aria-hidden className="size-6 rounded-full" style={{ background: tokens.color.semantic[k] }} />
                  <span className="text-[14px] font-medium text-ink">{t(`color.semanticNames.${k}`)}</span>
                  <span className="font-mono text-[12px] text-muted">{tokens.color.semantic[k]}</span>
                </li>
              ))}
            </ul>
          </Reveal>
          <Reveal index={1} inner className="lp-card p-8 sm:p-10">
            <h3 className={h3}>{t("color.logoTitle")}</h3>
            <ul className="mt-6 space-y-3">
              {([["logoInk", tokens.color.logoInk], ["logoStar", tokens.color.logoStar]] as const).map(([k, hex]) => (
                <li key={k} className="flex items-center gap-4 rounded-[18px] bg-mist p-3">
                  <span aria-hidden className="size-12 shrink-0 rounded-[14px]" style={{ background: hex }} />
                  <span className="min-w-0 flex-1"><span className="block text-[15px] font-semibold text-ink">{t(`color.${k}`)}</span><span className="font-mono text-[12.5px] text-muted">{hex}</span></span>
                  <CopyButton value={hex} {...copy} srLabel={t("copyLabel", { name: t(`color.${k}`) })} />
                </li>
              ))}
            </ul>
            <div className="mt-8 flex items-center justify-center gap-8 rounded-[20px] bg-white py-10 ring-1 ring-line [--logo-ink:#0B0B10] [--logo-star:#EF4036]">
              <Logo size={30} />
              <Mark size={36} />
            </div>
          </Reveal>
        </div>
      </Section>

      {/* Type */}
      <Section id="type" className="scroll-mt-28">
        <Reveal className="max-w-[780px]">
          <h2 className={h2}>{t("type.title")}</h2>
          <p className="lead mt-6">{t("type.lead")}</p>
        </Reveal>
        <div className="mt-14 grid gap-5 md:grid-cols-2">
          <Reveal inner className="lp-card-mist flex flex-col p-8 sm:p-10">
            <div className="flex items-baseline justify-between gap-4"><p className="text-[15px] font-semibold text-ink">{t("type.display")}</p><p className="text-end text-[13px] text-muted">{t("type.displaySpec")}</p></div>
            <p aria-hidden className="mt-6 font-display text-[clamp(120px,14vw,190px)] font-semibold leading-none tracking-[-0.05em] text-ink">Aa</p>
            <div className="mt-8 border-t border-line pt-8">
              <p className="font-display text-[clamp(36px,4vw,52px)] font-semibold leading-tight tracking-[-0.04em] text-ink">{t("type.sample1")}</p>
              <p className="mt-2 font-display text-[clamp(22px,2.2vw,28px)] font-semibold tracking-[-0.03em] text-ink">{t("type.sample2")}</p>
              <p className="eyebrow mt-4">{t("type.eyebrow")}</p>
            </div>
          </Reveal>
          <Reveal index={1} inner className="lp-card-mist flex flex-col p-8 sm:p-10">
            <div className="flex items-baseline justify-between gap-4"><p className="text-[15px] font-semibold text-ink">{t("type.text")}</p><p className="text-end text-[13px] text-muted">{t("type.textSpec")}</p></div>
            <p aria-hidden className="mt-6 font-sans text-[clamp(120px,14vw,190px)] font-normal leading-none tracking-[-0.02em] text-ink">Aa</p>
            <div className="mt-8 space-y-4 border-t border-line pt-8">
              <p className="text-[21px] leading-snug text-muted">{t("type.leadSample")}</p>
              <p className="text-[17px] leading-relaxed text-ink">{t("type.body")}</p>
              <p className="font-mono text-[13.5px] text-muted">{t("type.mono")} · {tokens.type.mono.replace(/"/g, "")}</p>
            </div>
          </Reveal>
        </div>
      </Section>

      {/* Mascot */}
      <Section tone="mist" id="mascot" className="scroll-mt-28">
        <Reveal className="max-w-[780px]">
          <h2 className={h2}>{t("mascot.title")}</h2>
          <p className="lead mt-6">{t("mascot.lead")}</p>
        </Reveal>
        <ul className="mt-14 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {POSES.map((pose) => (
            <li key={pose}>
              <a href={`/brand/mascot/${pose}.webp`} className="card-lift flex flex-col items-center rounded-[24px] bg-paper px-4 pb-4 pt-5 ring-1 ring-line" aria-label={t("mascot.openLabel", { pose })}>
                <Mascot pose={pose} size={140} className="h-auto w-[72%]" />
                <span className="mt-2 text-[13.5px] text-muted">{pose}</span>
              </a>
            </li>
          ))}
        </ul>
        <Reveal className="lp-card mt-10 grid gap-x-12 gap-y-6 p-8 sm:p-10 md:grid-cols-2">
          <ul className="space-y-6">
            {mascotDos.map((d) => (
              <li key={d.title} className="flex gap-3">
                <span aria-hidden className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-success text-white"><Glyph name="check" className="size-3" /></span>
                <span><span className="block text-[16px] font-semibold text-ink">{d.title}</span><span className="mt-1 block text-[14.5px] leading-relaxed text-muted">{d.body}</span></span>
              </li>
            ))}
          </ul>
          <ul className="space-y-6">
            {mascotDonts.map((d) => (
              <li key={d.title} className="flex gap-3">
                <span aria-hidden className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-danger text-white"><Glyph name="x" className="size-3" /></span>
                <span><span className="block text-[16px] font-semibold text-ink">{d.title}</span><span className="mt-1 block text-[14.5px] leading-relaxed text-muted">{d.body}</span></span>
              </li>
            ))}
          </ul>
        </Reveal>
      </Section>

      {/* Voice */}
      <Section id="voice" className="scroll-mt-28">
        <Reveal className="max-w-[780px]">
          <h2 className={h2}>{t("voice.title")}</h2>
          <p className="lead mt-6">{t("voice.lead")}</p>
        </Reveal>
        <dl className="mt-14 divide-y divide-line border-y border-line">
          {voice.map((r) => (
            <div key={r.rule} className="grid gap-4 py-7 lg:grid-cols-[220px_minmax(0,1fr)_minmax(0,1fr)] lg:gap-10">
              <dt className="font-display text-[19px] font-semibold tracking-[-0.015em] text-ink">{r.rule}</dt>
              <dd className="flex gap-3 text-[15.5px] leading-relaxed text-ink">
                <span className="mt-0.5 shrink-0 text-[12px] font-semibold uppercase tracking-[0.06em] text-success-text">{t("voice.say")}</span>
                <span>{r.say}</span>
              </dd>
              <dd className="flex gap-3 text-[15.5px] leading-relaxed text-muted">
                <span className="mt-0.5 shrink-0 text-[12px] font-semibold uppercase tracking-[0.06em] text-danger-text">{t("voice.not")}</span>
                <s className="decoration-danger/70">{r.not}</s>
              </dd>
            </div>
          ))}
        </dl>
      </Section>

      {/* Press */}
      <Section tone="mist" id="press" className="scroll-mt-28">
        <Reveal className="max-w-[780px]">
          <h2 className={h2}>{t("press.title")}</h2>
          <p className="lead mt-6">{t("press.lead")}</p>
        </Reveal>
        <div className="mt-14 grid gap-5 lg:grid-cols-3">
          {(["tagline", "oneLiner", "boilerplate"] as const).map((k, i) => {
            const text = t(`press.${k}Text`);
            return (
              <Reveal key={k} index={i} inner className="lp-card flex flex-col p-7 sm:p-8">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-[13px] font-medium uppercase tracking-[0.08em] text-muted">{t(`press.${k}`)}</p>
                  <CopyButton value={text} {...copy} srLabel={t("copyLabel", { name: t(`press.${k}`) })} />
                </div>
                <p className={k === "tagline" ? "mt-6 font-display text-[28px] font-semibold leading-tight tracking-[-0.025em] text-ink" : "mt-6 text-[15.5px] leading-relaxed text-ink"}>{text}</p>
              </Reveal>
            );
          })}
        </div>
        <Reveal className="lp-card mt-8 flex flex-col items-center px-8 py-14 text-center">
          <h3 className="display-3">{t("press.kitTitle")}</h3>
          <p className="body-lg mt-4 text-muted">
            {t.rich("press.kitBody", { email: () => <a href={`mailto:${SUPPORT_EMAIL}`} className="text-iris underline underline-offset-2">{SUPPORT_EMAIL}</a> })}
          </p>
        </Reveal>
      </Section>
    </>
  );
}
