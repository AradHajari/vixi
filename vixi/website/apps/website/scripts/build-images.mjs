#!/usr/bin/env node
/**
 * Responsive variants for the mascot and the gallery stills (next.config has images.unoptimized, so the site serves
 * pre-built files instead of an image optimizer). Needs dwebp/cwebp (libwebp) and avifenc (libavif):
 *
 *   node scripts/build-images.mjs        # skips variants newer than their source
 *
 * public/brand/mascot/<pose>.webp (768²)   → <pose>.avif + {96,192,320,512}/<pose>.{webp,avif}
 * public/brand/gallery/<key>.webp (960×1200) → <key>.avif + {480,720}/<key>.{webp,avif}
 * Used through components/brand/responsive.ts (srcset + <picture> with an AVIF source).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "tavix-img-"));
const fresh = (out, src) => existsSync(out) && statSync(out).mtimeMs >= statSync(src).mtimeMs;
const run = (cmd, args) => execFileSync(cmd, args, { stdio: ["ignore", "ignore", "inherit"] });

const SETS = [
  { dir: "public/brand/mascot", widths: [96, 192, 320, 512], aspect: 1 },
  { dir: "public/brand/mascot-dark", widths: [96, 192, 320, 512], aspect: 1 }, // light hands and feet for dark theme
  { dir: "public/brand/gallery", widths: [480, 720], aspect: 1200 / 960 },
];

let made = 0;
for (const { dir, widths, aspect } of SETS) {
  const abs = join(root, dir);
  for (const file of readdirSync(abs).filter((f) => f.endsWith(".webp"))) {
    const name = file.replace(/\.webp$/, "");
    const src = join(abs, file);
    const png = join(tmp, `${name}.png`);
    run("dwebp", ["-quiet", src, "-o", png]);
    const avif = (input, out) => run("avifenc", ["-q", "60", "--qalpha", "80", "-s", "6", "-j", "4", input, out]);
    if (!fresh(join(abs, `${name}.avif`), src)) { avif(png, join(abs, `${name}.avif`)); made++; }
    for (const w of widths) {
      const h = Math.round(w * aspect);
      mkdirSync(join(abs, String(w)), { recursive: true });
      const webp = join(abs, String(w), `${name}.webp`);
      if (!fresh(webp, src)) { run("cwebp", ["-quiet", "-q", "80", "-alpha_q", "90", "-resize", String(w), String(h), png, "-o", webp]); made++; }
      const out = join(abs, String(w), `${name}.avif`);
      if (!fresh(out, src)) {
        const small = join(tmp, `${name}-${w}.png`);
        run("dwebp", ["-quiet", webp, "-o", small]);
        avif(small, out);
        made++;
      }
    }
  }
}
rmSync(tmp, { recursive: true, force: true });
console.log(`images: ${made} variants written`);
