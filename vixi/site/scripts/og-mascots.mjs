#!/usr/bin/env node
/**
 * Converts the mascot poses (vixi/brand/mascot/*.webp) to 400 px PNGs in assets/og-mascot/ for the Open Graph
 * cards (satori, behind next/og, cannot decode webp). Run by hand after the mascot changes; the PNGs are committed.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const site = path.resolve(import.meta.dirname, "..");
const src = path.resolve(site, "../brand/mascot");
const out = path.join(site, "assets/og-mascot");
fs.mkdirSync(out, { recursive: true });
for (const f of fs.readdirSync(src).filter((f) => f.endsWith(".webp"))) {
  await sharp(path.join(src, f)).resize(400, 400).png({ compressionLevel: 9, palette: true }).toFile(path.join(out, f.replace(".webp", ".png")));
}
console.log("og mascots written");
