import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { TAVIX_WORDMARK_HEIGHT, TAVIX_WORDMARK_WIDTH } from "@vixi/ui/components/brand/logo-paths";
import type { MascotPose } from "@vixi/ui/lib/brand";
import { DEFAULT_LOCALE, LOCALE_INFO, type Locale } from "@vixi/ui/lib/i18n/config";
import { getTranslator } from "@/lib/i18n/translate";

/**
 * Shared Open Graph image (1200×630): paper background, Vixi AI wordmark, headline, subtitle, a mascot pose, a thin prism line.
 *
 * Per-page usage (e.g. app/[locale]/(site)/security/opengraph-image.tsx):
 *   import { localizedOgImage, OG_SIZE, OG_CONTENT_TYPE } from "@/lib/og";
 *   export default async function Image({ params }) {
 *     return localizedOgImage(await paramLocale(params), async (locale) => {
 *       const t = await getTranslator(locale, "security.og");
 *       return { eyebrow: t("eyebrow"), title: t("title"), subtitle: t("subtitle"), pose: "shield" };
 *     });
 *   }
 *
 * Scripts: satori (next/og) has no complex-script shaping and no bidi.
 * - Latin, Cyrillic, Greek, Vietnamese: Inter Tight (the full font, assets/fonts/og).
 * - Thai, Japanese, Korean, Chinese: a Noto face after Inter Tight (CJK subset to the locale's messages).
 * - Arabic, Persian, Hebrew, Hindi: satori throws on Arabic GSUB, lays Hebrew out in logical order and drops the
 *   Devanagari reordering/conjuncts, so these images use the English text plus the localized brand line, pre-shaped
 *   by HarfBuzz (scripts/og-fonts.mjs).
 * Every localized render is checked against the fonts' coverage and fully rendered inside a try, so a missing glyph or
 * a font error falls back to the English image instead of breaking the build.
 */
export const OG_SIZE = { width: 1200, height: 630 } as const;
export const OG_CONTENT_TYPE = "image/png";

export interface OgOptions {
  /** use "\n" to force a line break */
  title: string;
  subtitle?: string;
  pose?: MascotPose;
  /** small label above the title, e.g. "Use case" */
  eyebrow?: string;
}

// OG images are prerendered at build time, so the files are read from the source tree (no output tracing needed).
const cache = new Map<string, Promise<Buffer>>();
const fileData = (rel: string) => {
  let p = cache.get(rel);
  if (!p) cache.set(rel, (p = readFile(join(/* turbopackIgnore: true */ process.cwd(), rel))));
  return p;
};
const dataUri = async (rel: string, mime: string) => `data:${mime};base64,${(await fileData(rel)).toString("base64")}`;
const json = async <T,>(rel: string): Promise<T> => JSON.parse((await fileData(rel)).toString("utf8")) as T;

const FONT_DIR = "assets/fonts/og";
/** the Noto face each non-Latin locale needs after Inter Tight */
const SCRIPT_FONT: Partial<Record<Locale, string>> = {
  th: "NotoSansThai", ja: "NotoSansJP", ko: "NotoSansKR", "zh-CN": "NotoSansSC", "zh-TW": "NotoSansTC",
};
/** characters that need no glyph */
const IGNORABLE = /[\s​-‏⁠︎️]/u;

/** locales whose script satori can't shape: English text + the pre-shaped brand line */
const SHAPED_LINE: readonly Locale[] = ["ar", "fa", "he", "hi"];

interface ShapedLine { text: string; file: string; width: number; height: number }

/** The characters of `text` none of the locale's fonts can draw. Exported for the tests. */
export async function uncovered(locale: Locale, text: string): Promise<string[]> {
  const coverage = await json<Record<string, [number, number][]>>(`${FONT_DIR}/coverage.json`);
  const sets = ["InterTight", SCRIPT_FONT[locale]].filter(Boolean).map((f) => coverage[f as string] ?? []);
  const missing = new Set<string>();
  for (const ch of text) {
    if (IGNORABLE.test(ch)) continue;
    const cp = ch.codePointAt(0) ?? 0;
    if (!sets.some((r) => r.some(([a, b]) => cp >= a && cp <= b))) missing.add(ch);
  }
  return [...missing];
}

/** The pre-shaped brand line for ar/fa/he/hi, if it still matches the current translation. */
export async function shapedBrandLine(locale: Locale): Promise<(ShapedLine & { src: string }) | null> {
  const lines = await json<Record<string, ShapedLine>>(`${FONT_DIR}/lines.json`);
  const line = lines[locale];
  if (!line) return null;
  const tagline = (await getTranslator(locale))("brand.tagline");
  if (line.text !== tagline) {
    console.warn(`[og] the ${locale} brand line is out of date; run node scripts/og-fonts.mjs`);
    return null;
  }
  return { ...line, src: await dataUri(`${FONT_DIR}/${line.file}`, "image/svg+xml") };
}

/** A fully rendered PNG response (ImageResponse renders lazily, so errors would otherwise surface outside our try). */
async function render(opts: OgOptions, locale: Locale, brandLine: (ShapedLine & { src: string }) | null = null): Promise<Response> {
  const { title, subtitle, pose = "wave", eyebrow } = opts;
  const scriptFont = SCRIPT_FONT[locale];
  const latin = LOCALE_INFO[locale].script === "latin" || LOCALE_INFO[locale].script === "cyrillic";
  const cjk = LOCALE_INFO[locale].script === "cjk";
  const [semibold, medium, scriptSemi, scriptMedium, logo, mascot] = await Promise.all([
    fileData(`${FONT_DIR}/InterTight-600.ttf`),
    fileData(`${FONT_DIR}/InterTight-500.ttf`),
    scriptFont ? fileData(`${FONT_DIR}/${scriptFont}-600.ttf`) : null,
    scriptFont ? fileData(`${FONT_DIR}/${scriptFont}-500.ttf`) : null,
    dataUri("public/brand/tavix-wordmark-color.svg", "image/svg+xml"),
    dataUri(`public/brand/press/mascot/vixi-${pose}.png`, "image/png"),
  ]);
  // wide (CJK) characters take about twice the room of Latin ones
  const visualLength = (s: string) => [...s].reduce((n, c) => n + (cjk && /[^\u0000-ɏ]/.test(c) ? 1.9 : 1), 0);
  const longest = Math.max(...title.split("\n").map(visualLength));
  const titleSize = longest > 36 ? 56 : longest > 18 ? 68 : 80;
  const family = scriptFont ? `"Inter Tight", "${scriptFont}"` : `"Inter Tight"`;
  const tracking = (em: string) => (latin ? em : "normal");
  const fonts = [
    { name: "Inter Tight", data: semibold, weight: 600 as const, style: "normal" as const },
    { name: "Inter Tight", data: medium, weight: 500 as const, style: "normal" as const },
    ...(scriptFont && scriptSemi && scriptMedium
      ? [
          { name: scriptFont, data: scriptSemi, weight: 600 as const, style: "normal" as const },
          { name: scriptFont, data: scriptMedium, weight: 500 as const, style: "normal" as const },
        ]
      : []),
  ];
  // the brand line: 34px type in a box at most 700px wide
  const lineScale = brandLine ? Math.min(34 / 60, 700 / brandLine.width) : 0;
  const res = new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", position: "relative", background: "#FFFFFF", fontFamily: family, color: "#0B0B10" }}>
        {/* a faint single-tint halo behind Vixi */}
        <div
          style={{
            position: "absolute", right: 10, top: 70, width: 560, height: 520, display: "flex",
            background: "radial-gradient(circle at 50% 50%, rgba(91,79,245,0.09) 0%, rgba(91,79,245,0.04) 38%, rgba(255,255,255,0) 66%)",
          }}
        />
        <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "72px 0 80px 80px", width: 800 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={logo} height={36} width={Math.round(36 * TAVIX_WORDMARK_WIDTH / TAVIX_WORDMARK_HEIGHT)} alt="" />
          <div style={{ display: "flex", flexDirection: "column" }}>
            {eyebrow && <div style={{ fontSize: 26, fontWeight: 600, color: "#5B4FF5", marginBottom: 18, letterSpacing: tracking("-0.01em") }}>{eyebrow}</div>}
            <div style={{ display: "flex", flexDirection: "column", fontSize: titleSize, fontWeight: 600, lineHeight: latin || cjk ? (cjk ? 1.18 : 1.04) : 1.3, letterSpacing: tracking("-0.04em") }}>
              {title.split("\n").map((line) => <div key={line}>{line}</div>)}
            </div>
            {subtitle && <div style={{ fontSize: 30, fontWeight: 500, lineHeight: latin ? 1.3 : 1.45, color: "#6E6E73", marginTop: 24, letterSpacing: tracking("-0.015em") }}>{subtitle}</div>}
            {brandLine && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={brandLine.src} width={Math.round(brandLine.width * lineScale)} height={Math.round(brandLine.height * lineScale)} alt="" style={{ marginTop: 26 }} />
            )}
          </div>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={mascot} width={420} height={420} alt="" style={{ position: "absolute", right: 56, bottom: 96 }} />
        <div
          style={{
            position: "absolute", left: 0, right: 0, bottom: 0, height: 2, display: "flex",
            background: "linear-gradient(90deg, #8B7CFF 0%, #5EC8FF 36%, #5FE3B0 68%, #FFB38A 100%)",
          }}
        />
      </div>
    ),
    { ...OG_SIZE, fonts },
  );
  const body = await res.arrayBuffer();
  if (body.byteLength === 0) throw new Error("empty image");
  return new Response(body, { status: 200, headers: { "content-type": OG_CONTENT_TYPE, "cache-control": res.headers.get("cache-control") ?? "public, max-age=0, must-revalidate" } });
}

/** The English share image (Latin text only). */
export function ogImage(opts: OgOptions): Promise<Response> {
  return render(opts, DEFAULT_LOCALE);
}

/**
 * The share image for `locale`. `build(locale)` returns the image text in a given locale; it is called again with
 * English for ar/fa/he/hi and whenever the localized image can't be drawn.
 */
export async function localizedOgImage(locale: Locale, build: (locale: Locale) => OgOptions | Promise<OgOptions>): Promise<Response> {
  if (locale === DEFAULT_LOCALE) return render(await build(locale), locale);
  const english = async () => render(await build(DEFAULT_LOCALE), DEFAULT_LOCALE);
  try {
    if (SHAPED_LINE.includes(locale)) {
      const line = await shapedBrandLine(locale);
      return await render(await build(DEFAULT_LOCALE), DEFAULT_LOCALE, line);
    }
    const opts = await build(locale);
    const missing = await uncovered(locale, [opts.eyebrow, opts.title, opts.subtitle].filter(Boolean).join(" "));
    if (missing.length) {
      console.warn(`[og] ${locale}: no glyph for ${missing.slice(0, 12).join(" ")}; using the English image (run node scripts/og-fonts.mjs)`);
      return await english();
    }
    return await render(opts, locale);
  } catch (err) {
    console.warn(`[og] ${locale}: ${(err as Error).message}; using the English image`);
    return english();
  }
}
