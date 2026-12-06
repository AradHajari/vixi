#!/usr/bin/env node
/**
 * Builds the fonts and pre-shaped text the share (OG) images need beyond Latin (lib/og.tsx).
 *
 *   node scripts/og-fonts.mjs          # needs network (Google Fonts) and HarfBuzz (brew install harfbuzz)
 *
 * Writes assets/fonts/og/:
 *   InterTight-{500,600}.ttf       the full Inter Tight (Latin, Latin Extended, Cyrillic, Greek, Vietnamese)
 *   NotoSansThai-{500,600}.ttf     the whole font (small)
 *   NotoSans{JP,KR,SC,TC}-{500,600}.ttf        subset to the characters of messages/{ja,ko,zh-CN,zh-TW}.json
 *   coverage.json                  the code points each font covers (lib/og.tsx checks text against it)
 *   line-{ar,fa,he,hi}.svg + lines.json   the localized brand line, shaped by HarfBuzz
 *
 * Why: satori (next/og) has no complex-script shaping and no bidi. Thai and CJK render correctly with these fonts;
 * Arabic and Persian throw (`lookupType: 5 - substFormat: 3 is not yet supported`), Hebrew comes out in logical
 * (reversed) order and Devanagari loses its vowel reordering and conjuncts. So ar/fa/he/hi share images use the
 * English text plus this pre-shaped brand line.
 * Re-run after a translation changes the CJK/Thai OG copy or a brand line (lib/og.test.ts says when).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "assets/fonts/og");
const cache = join(tmpdir(), "tavix-og-fonts");
mkdirSync(out, { recursive: true });
mkdirSync(cache, { recursive: true });

const WEIGHTS = [500, 600];

async function download(family, weight) {
  const file = join(cache, `${family.replaceAll(" ", "")}-${weight}.ttf`);
  if (existsSync(file)) return file;
  // no User-Agent: Google Fonts answers with one whole TTF per weight (satori can't read woff2)
  const css = await (await fetch(`https://fonts.googleapis.com/css2?family=${family.replaceAll(" ", "+")}:wght@${weight}`)).text();
  const url = css.match(/url\((https:[^)]+\.ttf)\)/)?.[1];
  if (!url) throw new Error(`no TTF for ${family} ${weight}`);
  writeFileSync(file, Buffer.from(await (await fetch(url)).arrayBuffer()));
  return file;
}

function unicodes(file) {
  return execFileSync("hb-info", ["--list-unicodes", file], { encoding: "utf8", maxBuffer: 64 << 20 })
    .split("\n").map((l) => l.match(/^U\+([0-9A-F]+)/)?.[1]).filter(Boolean).map((h) => parseInt(h, 16));
}

/** [start, end] runs, so the JSON stays small */
function ranges(cps) {
  const s = [...new Set(cps)].sort((a, b) => a - b);
  const r = [];
  for (const c of s) {
    const last = r.at(-1);
    if (last && c === last[1] + 1) last[1] = c; else r.push([c, c]);
  }
  return r;
}

function messageChars(locale) {
  const text = readFileSync(join(root, `messages/${locale}.json`), "utf8");
  const cps = new Set([...text].map((c) => c.codePointAt(0)));
  for (let c = 0x20; c < 0x7f; c++) cps.add(c); // ASCII, for brand names and digits
  return [...cps].filter((c) => c >= 0x20);
}

const coverage = {};

for (const w of WEIGHTS) {
  const src = await download("Inter Tight", w);
  writeFileSync(join(out, `InterTight-${w}.ttf`), readFileSync(src));
  coverage.InterTight = ranges(unicodes(src));
}

for (const family of ["Noto Sans Thai"]) {
  const name = family.replaceAll(" ", "");
  for (const w of WEIGHTS) {
    const src = await download(family, w);
    writeFileSync(join(out, `${name}-${w}.ttf`), readFileSync(src));
    coverage[name] = ranges(unicodes(src));
  }
}

const CJK = { ja: "Noto Sans JP", ko: "Noto Sans KR", "zh-CN": "Noto Sans SC", "zh-TW": "Noto Sans TC" };
for (const [locale, family] of Object.entries(CJK)) {
  const name = family.replaceAll(" ", "");
  const chars = join(cache, `${locale}.chars`);
  writeFileSync(chars, messageChars(locale).map((c) => c.toString(16)).join(","));
  for (const w of WEIGHTS) {
    const src = await download(family, w);
    const dest = join(out, `${name}-${w}.ttf`);
    execFileSync("hb-subset", [src, `--unicodes-file=${chars}`, "--output-file", dest]);
    coverage[name] = ranges(unicodes(dest));
  }
}
writeFileSync(join(out, "coverage.json"), `${JSON.stringify(coverage)}\n`);

// The localized brand line for the scripts satori can't shape, as SVG paths from HarfBuzz. hb-view shapes one
// direction at a time, so this does the (simple) bidi itself: in RTL text, Latin runs (brand names, digits) are
// shaped LTR, everything else RTL, and the runs are laid out right to left.
const SHAPED = { ar: "Noto Sans Arabic", fa: "Noto Sans Arabic", he: "Noto Sans Hebrew", hi: "Noto Sans Devanagari" };
const lines = {};
function shapeRun(font, text, dir, idPrefix) {
  const svg = execFileSync("hb-view", [
    "--font-size=60", "--margin=0", "--foreground=0B0B10", "--background=FFFFFF00", `--direction=${dir}`, "-O", "svg", font, text,
  ], { encoding: "utf8" });
  const [, width, height] = svg.match(/width="([\d.]+)" height="([\d.]+)"/) ?? [];
  const body = svg.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "")
    .replaceAll('id="', `id="${idPrefix}`).replaceAll('href="#', `href="#${idPrefix}`);
  return { width: Number(width), height: Number(height), body };
}
for (const [locale, family] of Object.entries(SHAPED)) {
  const text = JSON.parse(readFileSync(join(root, `messages/${locale}.json`), "utf8")).brand.tagline;
  const font = await download(family, 600);
  const rtl = locale !== "hi";
  const runs = (rtl ? text.split(/([A-Za-z0-9](?:[A-Za-z0-9 .\-]*[A-Za-z0-9])?)/).filter(Boolean)
    : [text]).map((s, i) => shapeRun(font, s, !rtl || /^[A-Za-z0-9]/.test(s) ? "ltr" : "rtl", `r${i}-`));
  const width = runs.reduce((n, r) => n + r.width, 0);
  const height = Math.max(...runs.map((r) => r.height));
  let x = rtl ? width : 0;
  const parts = runs.map((r) => {
    if (rtl) x -= r.width; // the first run sits at the right edge
    const at = x;
    if (!rtl) x += r.width;
    return `<svg x="${at.toFixed(2)}" y="0" width="${r.width}" height="${r.height}" viewBox="0 0 ${r.width} ${r.height}" overflow="visible">${r.body}</svg>`;
  });
  const file = `line-${locale}.svg`;
  writeFileSync(join(out, file), `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join("")}</svg>\n`);
  lines[locale] = { text, file, width, height, sha: createHash("sha1").update(text).digest("hex").slice(0, 12) };
}
writeFileSync(join(out, "lines.json"), `${JSON.stringify(lines, null, 2)}\n`);

console.log("og fonts →", out);
for (const [k, v] of Object.entries(coverage)) console.log(`  ${k}: ${v.reduce((n, [a, b]) => n + b - a + 1, 0)} code points`);
