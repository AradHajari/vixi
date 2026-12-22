import type { ReactNode } from "react";

import { VixiLogo } from "../../ui/brand/logo";
import { Mascot } from "../../ui/brand/mascot";
import type { MascotPose } from "../../ui/brand/poses";
import { cx } from "../../ui/cx";
import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { Reveal, Section } from "../marketing";
import { PageHero } from "./parts";

type Tile = "paper" | "ink" | "mist";

interface Asset {
  file: string;
  title: string;
  note: string;
  tile: Tile;
}

const WORDMARKS: Asset[] = [
  { file: "vixi-wordmark-color", title: "Wordmark", note: "For light backgrounds", tile: "paper" },
  {
    file: "vixi-wordmark-color-dark",
    title: "Wordmark, on dark",
    note: "For dark backgrounds",
    tile: "ink",
  },
  { file: "vixi-app-icon", title: "App icon", note: "For app lists and stores", tile: "mist" },
  {
    file: "vixi-wordmark-ink",
    title: "Wordmark, black",
    note: "When color isn’t possible",
    tile: "paper",
  },
  {
    file: "vixi-wordmark-white",
    title: "Wordmark, white",
    note: "When color isn’t possible",
    tile: "ink",
  },
  {
    file: "vixi-wordmark-red",
    title: "Wordmark, red",
    note: "When color isn’t possible",
    tile: "paper",
  },
];

const SYMBOLS: Asset[] = [
  { file: "vixi-symbol-color", title: "Symbol", note: "On light", tile: "paper" },
  { file: "vixi-symbol-color-dark", title: "On dark", note: "White and red", tile: "ink" },
  { file: "vixi-symbol-ink", title: "Black", note: "One color", tile: "paper" },
  { file: "vixi-symbol-white", title: "White", note: "One color", tile: "ink" },
  { file: "vixi-symbol-red", title: "Red", note: "One color", tile: "paper" },
];

const TILE: Record<Tile, string> = {
  paper: "bg-white ring-1 ring-[#E6E6EB]",
  ink: "bg-[#0B0B10] ring-1 ring-line",
  mist: "bg-[#F5F5F7]",
};

const COLORS = [
  { name: "Vixi red", light: "#EF4036", dark: "#EF4036", use: "The star and the mascot" },
  { name: "Ink", light: "#0B0B10", dark: "#F5F5F7", use: "Text and main buttons" },
  { name: "Paper", light: "#FFFFFF", dark: "#000000", use: "Page background" },
  { name: "Mist", light: "#F5F5F7", dark: "#0F0F13", use: "Sections and cards" },
  { name: "Line", light: "#E6E6EB", dark: "#26262E", use: "Hairlines" },
  { name: "Muted", light: "#6E6E73", dark: "#A1A1AA", use: "Secondary text" },
  { name: "Iris", light: "#5B4FF5", dark: "#9D90FF", use: "Links and accents" },
];

const POSES: Array<[MascotPose, string]> = [
  ["wave", "Wave"],
  ["hello2", "Hello"],
  ["code", "Code"],
  ["branch", "Branch"],
  ["approve", "Approve"],
  ["shield", "Shield"],
  ["memory", "Memory"],
  ["devices", "Devices"],
  ["idea", "Idea"],
  ["read", "Read"],
  ["chat", "Chat"],
  ["voice", "Voice"],
  ["point", "Point"],
  ["peek", "Peek"],
  ["celebrate", "Celebrate"],
  ["heart", "Heart"],
  ["music", "Music"],
  ["morning", "Morning"],
  ["sleep", "Sleep"],
];

const DESCRIPTIONS = [
  { title: "In a few words", text: "One app for all your AI agents." },
  {
    title: "In a sentence",
    text: "Vixi runs Claude Code, Codex and other AI agents side by side, with one memory between them, on the plans you already have.",
  },
  {
    title: "In a paragraph",
    text: "Vixi is a free, open-source app for Mac, Windows, Linux, Android and the web. It runs AI coding agents such as Claude Code, Codex, OpenCode and Antigravity on your own computer, with your own accounts. The agents share one memory, can work in your browser and desktop apps, and can hand a task to one another. Vixi AI makes it under MIT + NO CLAUDE (MITNC-1.0), built on the open-source T3 Code.",
  },
];

const RULES = [
  { title: "Give it room", body: "Keep half the height of the letters clear on every side." },
  { title: "Keep it readable", body: "The wordmark is at least 14 px tall, and the symbol 16 px." },
  {
    title: "Leave it as it is",
    body: "Don’t recolor, stretch, rotate or outline it, or add effects.",
  },
];

function CopyButton({ text, label }: { text: string; label: string }) {
  const t = useT("common");
  return (
    <button
      type="button"
      data-copy={text}
      data-copied={t("copied")}
      aria-label={label}
      className="hit inline-flex h-7 shrink-0 items-center rounded-full bg-mist px-3 text-[12.5px] font-medium text-ink/80 ring-1 ring-inset ring-line hover:text-ink"
    >
      <span data-copy-label aria-live="polite">
        {t("copy")}
      </span>
    </button>
  );
}

function AssetTile({ asset, square, index }: { asset: Asset; square?: boolean; index: number }) {
  const icon = asset.file === "vixi-app-icon";
  return (
    <Reveal as="li" index={index}>
      <div
        className={cx(
          "flex items-center justify-center rounded-[24px] px-6",
          square ? "aspect-square" : "aspect-[4/3]",
          TILE[asset.tile],
        )}
      >
        <img
          src={`/brand/logo/${asset.file}.svg`}
          alt=""
          loading="lazy"
          width={square ? 88 : icon ? 112 : 210}
          height={square ? 88 : icon ? 112 : 40}
          className={
            square
              ? "size-[72px] sm:size-[88px]"
              : icon
                ? "size-[112px]"
                : "h-auto w-full max-w-[210px]"
          }
        />
      </div>
      <div className="mt-4 flex items-start justify-between gap-3 px-1">
        <div>
          <p className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{asset.title}</p>
          <p className="text-[13px] text-muted">{asset.note}</p>
        </div>
        <span className="flex gap-3 text-[14px] font-medium text-iris">
          <a
            href={`/brand/logo/${asset.file}.svg`}
            download
            aria-label={`${asset.title}, SVG`}
            className="hit hover:underline"
          >
            SVG
          </a>
          {icon && (
            <a href={`/brand/logo/${asset.file}-1024.png`} download className="hit hover:underline">
              PNG
            </a>
          )}
        </span>
      </div>
    </Reveal>
  );
}

function Head({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Reveal className="mb-12 max-w-[760px] lg:mb-16">
      <h2 className="display-2">{title}</h2>
      <p className="lead mt-5">{children}</p>
    </Reveal>
  );
}

function BrandPageBody() {
  return (
    <>
      <PageHero
        layout="split"
        title="The Vixi AI brand."
        lead="Logos, colors, Vixi and ready-made descriptions, for anyone writing about Vixi."
        pose="wave"
      >
        <a href="#logo" className="btn-pill btn-pill-primary btn-pill-lg">
          Get the logo
        </a>
        <a href="#descriptions" className="btn-pill btn-pill-secondary btn-pill-lg">
          Copy a description
        </a>
      </PageHero>

      <Section id="logo" className="!pt-10">
        <Head title="The logo.">
          The wordmark is VIXI, with the symbol as its X: four rounded squares around a red star.
          Use the symbol alone in small spaces.
        </Head>
        <ul className="grid gap-x-5 gap-y-9 sm:grid-cols-2 lg:grid-cols-3">
          {WORDMARKS.map((asset, i) => (
            <AssetTile key={asset.file} asset={asset} index={i % 3} />
          ))}
        </ul>
        <ul className="mt-16 grid grid-cols-2 gap-x-5 gap-y-9 sm:grid-cols-3 lg:grid-cols-5">
          {SYMBOLS.map((asset, i) => (
            <AssetTile key={asset.file} asset={asset} square index={i} />
          ))}
        </ul>
        <dl className="mt-16 grid gap-8 border-t border-line pt-10 md:grid-cols-3">
          {RULES.map((rule) => (
            <div key={rule.title}>
              <dt className="font-display text-[20px] font-semibold tracking-[-0.018em] text-ink">
                {rule.title}
              </dt>
              <dd className="mt-2 text-[16px] leading-relaxed text-muted">{rule.body}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section tone="mist" id="color">
        <Head title="Color.">
          Mostly ink and paper, with red for Vixi and iris for links. The narrow half of a swatch is
          the color in dark mode.
        </Head>
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-7">
          {COLORS.map((color, i) => (
            <Reveal
              as="li"
              key={color.name}
              index={i}
              className="flex flex-col overflow-hidden rounded-[22px] bg-paper ring-1 ring-line"
            >
              <span className="flex h-[110px] border-b border-line" aria-hidden>
                <span className="flex-1" style={{ background: color.light }} />
                {color.dark !== color.light && (
                  <span className="w-[28%]" style={{ background: color.dark }} />
                )}
              </span>
              <div className="flex flex-1 flex-col p-4">
                <p className="text-[15px] font-semibold text-ink">{color.name}</p>
                <p className="mt-1 text-[12.5px] leading-snug text-muted">{color.use}</p>
                <p className="mb-4 mt-2 font-mono text-[12px] leading-relaxed text-muted">
                  {color.light}
                  {color.dark !== color.light && (
                    <>
                      <br />
                      {color.dark}
                    </>
                  )}
                </p>
                <div className="mt-auto">
                  <CopyButton text={color.light} label={`Copy ${color.name}, ${color.light}`} />
                </div>
              </div>
            </Reveal>
          ))}
        </ul>
      </Section>

      <Section id="mascot">
        <Head title="Meet Vixi.">
          A small, bright red flower with round eyes and a smile. Choose a pose to download it with
          a transparent background. Please don’t recolor or stretch Vixi.
        </Head>
        <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 sm:gap-4 lg:grid-cols-5">
          {POSES.map(([pose, name]) => (
            <li key={pose}>
              <a
                href={`/brand/mascot/${pose}.webp`}
                download={`vixi-${name.toLowerCase()}.webp`}
                aria-label={`Download the ${name.toLowerCase()} pose`}
                className="pose-tile group flex flex-col items-center rounded-[22px] bg-mist px-2 pb-3 pt-4 transition-shadow hover:shadow-[var(--shadow)] sm:pb-4"
              >
                <Mascot pose={pose} size={160} alt="" className="h-auto w-full max-w-[160px]" />
                <span className="mt-1 text-[13px] font-medium text-muted group-hover:text-ink">
                  {name}
                </span>
              </a>
            </li>
          ))}
        </ul>
      </Section>

      <Section tone="mist" id="descriptions">
        <Head title="How to describe it.">
          Use these as they are. Vixi AI is the company, and Vixi is the app.
        </Head>
        <div className="grid gap-5 lg:grid-cols-3">
          {DESCRIPTIONS.map((description, i) => (
            <Reveal
              key={description.title}
              index={i}
              inner
              className="rounded-[28px] bg-paper p-7 ring-1 ring-line sm:p-8"
            >
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-[15px] font-semibold text-muted">{description.title}</h3>
                <CopyButton text={description.text} label={`Copy: ${description.title}`} />
              </div>
              <p className="mt-5 text-[17px] leading-relaxed text-ink">{description.text}</p>
            </Reveal>
          ))}
        </div>
      </Section>

      <Section tight className="text-center">
        <div className="flex flex-col items-center gap-6">
          <VixiLogo size={34} />
          <p className="text-[16px] text-muted">
            Need something else? Write to{" "}
            <a href="mailto:support@tavix.dev" className="text-iris underline underline-offset-2">
              support@tavix.dev
            </a>
            .
          </p>
        </div>
      </Section>
    </>
  );
}

export const BrandPage = withPageI18n(BrandPageBody);
