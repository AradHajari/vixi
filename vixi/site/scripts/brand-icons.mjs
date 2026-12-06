#!/usr/bin/env node
/**
 * Generates the site's icons from vixi/brand/logo (run by hand after a logo change; the PNGs are committed):
 *   app/icon.svg              browser tab: the bare mark, black squares + red star (white squares on dark tab bars)
 *   app/favicon.ico           16/32/48, the bare mark on transparent (BRAND.md, Logo)
 *   app/apple-icon.png        180, full-bleed app icon (iOS rounds it)
 *   public/icon-192.png, icon-512.png       the app icon (black rounded square)
 *   public/icon-maskable-512.png            full-bleed black, mark inside the safe zone
 * Needs sharp (installed with next).
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const site = path.resolve(import.meta.dirname, "..");
const logo = (f) => fs.readFileSync(path.resolve(site, "../brand/logo", f), "utf8");
const markColor = logo("vixi-mark-color.svg");
const appIcon = logo("vixi-app-icon.svg");

// Pull the two paths (squares, star) out of the colour mark so the icon variants share the exact geometry.
const paths = [...markColor.matchAll(/<path fill="([^"]+)" d="([^"]+)"/g)].map((m) => ({ fill: m[1], d: m[2] }));
const squares = paths.find((p) => p.fill.toUpperCase() !== "#EF4036");
const star = paths.find((p) => p.fill.toUpperCase() === "#EF4036");
if (!squares || !star) throw new Error("vixi-mark-color.svg: expected a squares path and a red star path");

const tabSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-16 -16 448 448"><style>.s{fill:${squares.fill}}@media (prefers-color-scheme:dark){.s{fill:#FFFFFF}}</style><path class="s" d="${squares.d}"/><path fill="${star.fill}" d="${star.d}"/></svg>\n`;
fs.writeFileSync(path.join(site, "app/icon.svg"), tabSvg);

const bareMark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-16 -16 448 448"><path fill="${squares.fill}" d="${squares.d}"/><path fill="${star.fill}" d="${star.d}"/></svg>`;
const fullBleed = (scale) => {
  const size = 1024, m = size * scale, off = (size - m) / 2, k = m / 416;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="${squares.fill}"/><g transform="translate(${off} ${off}) scale(${k})"><path fill="#FFFFFF" d="${squares.d}"/><path fill="${star.fill}" d="${star.d}"/></g></svg>`;
};

const png = (svg, size) => sharp(Buffer.from(svg), { density: 600 }).resize(size, size).png().toBuffer();

await fs.promises.writeFile(path.join(site, "public/icon-192.png"), await png(appIcon, 192));
await fs.promises.writeFile(path.join(site, "public/icon-512.png"), await png(appIcon, 512));
await fs.promises.writeFile(path.join(site, "public/icon-maskable-512.png"), await png(fullBleed(0.4), 512));
await fs.promises.writeFile(path.join(site, "app/apple-icon.png"), await png(fullBleed(0.46), 180));

// favicon.ico: an ICO container holding PNG images (supported by every current browser).
const sizes = [16, 32, 48];
const images = await Promise.all(sizes.map((s) => png(bareMark, s)));
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
let offset = 6 + 16 * sizes.length;
const entries = sizes.map((s, i) => {
  const e = Buffer.alloc(16);
  e.writeUInt8(s, 0); e.writeUInt8(s, 1); e.writeUInt8(0, 2); e.writeUInt8(0, 3);
  e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(images[i].length, 8); e.writeUInt32LE(offset, 12);
  offset += images[i].length;
  return e;
});
fs.writeFileSync(path.join(site, "app/favicon.ico"), Buffer.concat([header, ...entries, ...images]));
console.log("icons written");
