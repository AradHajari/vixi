/**
 * Every next/font face the site uses. Inter + Inter Tight cover Latin (incl. Vietnamese, Turkish, Polish), Cyrillic
 * and Greek. Scripts they lack get a Noto face that is only *applied* (and so only downloaded) on that locale's
 * pages: `preload: false`, and its CSS variable is set only on that locale's <html> (see fontClassName and
 * app/i18n.css). CJK uses the platform fonts (PingFang, Hiragino, Yu Gothic, Apple SD Gothic Neo, Microsoft
 * YaHei/JhengHei, Malgun Gothic, Noto Sans CJK on Android/Linux): self-hosting them would add megabytes per page.
 */
import { Inter, Inter_Tight, Noto_Sans_Arabic, Noto_Sans_Devanagari, Noto_Sans_Hebrew, Noto_Sans_Thai } from "next/font/google";
import { LOCALE_INFO, type Locale } from "@vixi/ui/lib/i18n/config";

// Only the display face (the hero headline, the LCP) is preloaded; Inter (body text) loads from the CSS as soon as
// text needs it, so it stays off the first paint's critical path.
export const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap", preload: false });
export const interTight = Inter_Tight({ subsets: ["latin"], weight: ["500", "600", "700", "800"], variable: "--font-inter-tight", display: "swap" });

const notoArabic = Noto_Sans_Arabic({ subsets: ["arabic"], variable: "--font-noto-arabic", display: "swap", preload: false, fallback: ["Geeza Pro", "Segoe UI", "Tahoma", "sans-serif"] });
const notoHebrew = Noto_Sans_Hebrew({ subsets: ["hebrew"], variable: "--font-noto-hebrew", display: "swap", preload: false });
const notoDevanagari = Noto_Sans_Devanagari({ subsets: ["devanagari"], variable: "--font-noto-devanagari", display: "swap", preload: false });
const notoThai = Noto_Sans_Thai({ subsets: ["thai"], variable: "--font-noto-thai", display: "swap", preload: false });

const SCRIPT_FONT = { arabic: notoArabic, hebrew: notoHebrew, devanagari: notoDevanagari, thai: notoThai } as const;

/** Classes for <html>: the Latin faces everywhere, plus the locale's script face when it needs one. */
export function fontClassName(locale: Locale = "en"): string {
  const script = LOCALE_INFO[locale].script;
  const extra = script in SCRIPT_FONT ? SCRIPT_FONT[script as keyof typeof SCRIPT_FONT].variable : "";
  return [inter.variable, interTight.variable, extra].filter(Boolean).join(" ");
}
