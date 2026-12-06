#!/usr/bin/env node
// Builds public/brand/tavix-press-kit.zip: logos, app icons, Vixi mascot PNGs and the brand guidelines.
// Usage (from apps/website): node scripts/build-press-kit.mjs   — needs the `zip` CLI (macOS/Linux).
// PNGs larger than 1024 px are downscaled with `sips` (macOS) when available, to keep the kit small.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(web, "../..");
const pub = join(web, "public");
const out = join(pub, "brand", "tavix-press-kit.zip");
const MAX_PX = 1024;

const stage = mkdtempSync(join(tmpdir(), "tavix-press-kit-"));
const root = join(stage, "tavix-press-kit");
const put = (from, to) => { mkdirSync(dirname(join(root, to)), { recursive: true }); cpSync(from, join(root, to)); };

// Logos: the wordmark and the X symbol in color (black + red, light backgrounds), color-dark (white + red, dark backgrounds)
// and one color: currentColor, ink (black), white and red. Built by docs/brand/tools/build_logo.py.
for (const name of ["tavix-wordmark", "tavix-mark"]) {
  for (const suffix of ["-color", "-color-dark", "", "-ink", "-white", "-red"]) put(join(pub, `brand/${name}${suffix}.svg`), `logo/${name}${suffix}.svg`);
}
put(join(repo, "docs/brand/logo-sheet.png"), "logo/tavix-logo-sheet.png");
// PNG exports (transparent) for tools that can't take SVG. Built by docs/brand/tools/build_app_icons.py.
for (const f of ["tavix-wordmark-color", "tavix-wordmark-color-dark", "tavix-mark-color", "tavix-mark-color-dark"]) put(join(pub, `brand/press/logo/${f}.png`), `logo/${f}.png`);

// App icon.
put(join(pub, "brand/tavix-app-icon.svg"), "app-icon/tavix-app-icon.svg");
put(join(pub, "brand/press/logo/tavix-app-icon-1024.png"), "app-icon/tavix-app-icon-1024.png");
put(join(pub, "icon-512.png"), "app-icon/tavix-app-icon-512.png");
put(join(pub, "icon-192.png"), "app-icon/tavix-app-icon-192.png");
put(join(pub, "apple-touch-icon.png"), "app-icon/tavix-app-icon-180.png");
put(join(pub, "icon-maskable-512.png"), "app-icon/tavix-app-icon-maskable-512.png");
put(join(pub, "brand/tavix-favicon-16.svg"), "app-icon/tavix-favicon-16.svg");
// Social profile pictures: the symbol alone (the brand icon), black and white grounds, circle-crop safe.
// Plus the Meet Vixi posts, stories and profile banners.
for (const f of readdirSync(join(pub, "brand/press/social")).filter((n) => n.endsWith(".png")).sort()) put(join(pub, `brand/press/social/${f}`), `social/${f}`);

// Mascot poses (transparent PNG).
const mascotDir = join(pub, "brand/press/mascot");
const poses = readdirSync(mascotDir).filter((f) => f.endsWith(".png")).sort();
const hasSips = (() => { try { execFileSync("sips", ["--help"], { stdio: "ignore" }); return true; } catch { return false; } })();
for (const f of poses) {
  const dest = join(root, "mascot", f);
  put(join(mascotDir, f), `mascot/${f}`);
  if (hasSips) {
    const w = Number(/pixelWidth: (\d+)/.exec(execFileSync("sips", ["-g", "pixelWidth", dest], { encoding: "utf8" }))?.[1] ?? 0);
    if (w > MAX_PX) execFileSync("sips", ["-Z", String(MAX_PX), dest], { stdio: "ignore" });
  }
}

// Guidelines.
put(join(repo, "docs/brand/BRAND.md"), "BRAND.md");
put(join(repo, "docs/brand/LOGO.md"), "LOGO.md");
writeFileSync(
  join(root, "README.txt"),
  [
    "Vixi AI press kit",
    "",
    "logo/      The Vixi AI wordmark and the X symbol: color (black and red) for light backgrounds, color-dark (white and red) for dark ones, and one-color black, white and red versions (SVG), PNG exports of the color versions, and the logo sheet.",
    "app-icon/  The Vixi AI app icon as SVG and PNG (1024, 512, 192, 180, maskable), and the simplified 16 px favicon (the red star on black).",
    `mascot/    Vixi, the Vixi AI mascot: ${poses.length} poses as transparent PNGs.`,
    "social/    Profile pictures (the Vixi AI symbol on black and on white, 1024 px), Meet Vixi posts and stories, X header and LinkedIn banner.",
    "BRAND.md   Brand guidelines: names, voice, colors, type, logo and mascot rules.",
    "LOGO.md    Logo construction: grid, clear space, minimum sizes and don'ts.",
    "",
    "Please don't recolor, stretch or add effects to the logo or to Vixi.",
    "Full guidelines online: /brand",
    "",
  ].join("\n"),
);

if (!existsSync(root)) throw new Error("staging failed");
rmSync(out, { force: true });
execFileSync("zip", ["-r", "-X", "-q", "-9", out, "tavix-press-kit"], { cwd: stage });
rmSync(stage, { recursive: true, force: true });
const mb = statSync(out).size / 1024 / 1024;
console.log(`Wrote ${out} (${mb.toFixed(1)} MB, ${poses.length} mascot poses)`);
if (mb > 16) { console.error("Press kit is over 16 MB"); process.exit(1); }
