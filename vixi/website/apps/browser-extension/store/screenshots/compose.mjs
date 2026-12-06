// Step 2 of the Chrome Web Store screenshots: lays the raw captures from capture.mjs (real extension UI, 2x) out on
// 1280x800 brand frames with a short caption, and writes 24-bit PNGs (no alpha) next to this file.
// Only the frame, the caption and the card shadows are drawn here; every UI pixel comes from the capture.
//
//   node apps/browser-extension/store/screenshots/compose.mjs [rawDir]
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const RAW = process.argv[2] ?? join(tmpdir(), "vixi-store-shots-raw");
const FONTS = fileURLToPath(new URL("../../../website/assets/fonts/og/", import.meta.url));

/** A raw capture as an <img> at 1x (the captures are 2x), optionally scaled. */
function img(name, scale = 1) {
  const buf = readFileSync(join(RAW, `${name}.png`));
  const w = buf.readUInt32BE(16) / 2;
  const h = buf.readUInt32BE(20) / 2;
  return { w: w * scale, h: h * scale, tag: `<img src="data:image/png;base64,${buf.toString("base64")}" width="${w * scale}" height="${h * scale}" alt="">` };
}

const font = (file, weight) =>
  `@font-face { font-family: "Inter Tight"; font-weight: ${weight}; src: url(data:font/ttf;base64,${readFileSync(join(FONTS, file)).toString("base64")}) format("truetype"); }`;

const CSS = `
${font("InterTight-600.ttf", 600)}
${font("InterTight-500.ttf", 500)}
:root { --ink: #0b0b10; --muted: #6e6e73; --mist: #f5f5f7; --hair: rgb(11 11 16 / 0.08); --star: #ef4036; }
* { box-sizing: border-box; }
html, body { margin: 0; width: 1280px; height: 800px; overflow: hidden; }
body { position: relative; background: var(--mist); color: var(--ink); -webkit-font-smoothing: antialiased;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
body.dark { background: #0b0b10; color: #f5f5f7; --muted: #a1a1aa; --hair: rgb(255 255 255 / 0.12); }
.cap { position: absolute; top: 50px; left: 0; right: 0; text-align: center; }
.cap h1 { margin: 0; font: 600 44px/1.08 "Inter Tight", sans-serif; letter-spacing: -0.035em; }
.cap p { margin: 12px auto 0; max-width: 860px; font-size: 20px; line-height: 28px; color: var(--muted); letter-spacing: -0.005em; }
.card { position: absolute; overflow: hidden; border-radius: 14px; background: #fff;
  box-shadow: 0 0 0 1px var(--hair), 0 8px 20px -6px rgb(11 11 16 / 0.12), 0 32px 80px -16px rgb(11 11 16 / 0.30); }
body.dark .card { background: #000; box-shadow: 0 0 0 1px var(--hair), 0 32px 80px -16px rgb(0 0 0 / 0.8); }
.card img { display: block; }
.label { position: absolute; font-size: 15px; line-height: 20px; color: var(--muted); }
.label b { color: var(--ink); font-weight: 600; }
body.dark .label b { color: #f5f5f7; }
.step { position: absolute; display: flex; align-items: center; gap: 10px; font: 500 17px/22px "Inter Tight", sans-serif; letter-spacing: -0.01em; }
.step i { font-style: normal; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; background: var(--ink); color: #fff; font: 600 14px/1 "Inter Tight", sans-serif; }
`;

const at = (x, y, el, cls = "card") => `<div class="${cls}" style="left:${x}px;top:${y}px;width:${el.w}px;height:${el.h}px">${el.tag}</div>`;
const caption = (h1, p) => `<div class="cap"><h1>${h1}</h1><p>${p}</p></div>`;

const SHOTS = {
  "01-uses-your-tabs": () => {
    const page = img("page-reserve-active");
    const pop = img("popup-active");
    return caption("Let Vixi AI use your Chrome tabs", "Vixi opens pages, fills in forms and clicks for you, signed in as you.")
      + at(64, 178, page) + at(1280 - 44 - pop.w, 150, pop);
  },
  "02-connect": () => {
    const shots = [img("popup-unpaired"), img("popup-pairing"), img("popup-ready")];
    const steps = ["Connect", "Approve in Vixi AI", "Ready"];
    const gap = 44;
    const total = shots.reduce((s, x) => s + x.w, 0) + gap * (shots.length - 1);
    let x = (1280 - total) / 2;
    let html = caption("Connect in one click", "Approve this browser in the Vixi AI app. Disconnect it any time.");
    shots.forEach((s, i) => {
      html += `<div class="step" style="left:${x + 4}px;top:204px"><i>${i + 1}</i>${steps[i]}</div>`;
      html += at(x, 244, s);
      x += s.w + gap;
    });
    return html;
  },
  "03-in-control": () => {
    const pills = [img("pill-active", 1.1), img("pill-takeover", 1.1), img("pill-stopped", 1.1)];
    const labels = [
      "<b>Vixi is working.</b> A red outline marks its tab.",
      "<b>You took over.</b> Vixi waits until you hand it back.",
      "<b>You pressed Stop.</b> Vixi stops on that tab.",
    ];
    const pop = img("popup-paused", 1.15);
    let html = caption("You're always in control", "Take over a tab, stop Vixi, or pause it for the whole browser.");
    const x = 64;
    let y = 186;
    pills.forEach((p, i) => {
      html += `<div class="label" style="left:${x + 2}px;top:${y}px">${labels[i]}</div>`;
      html += at(x, y + 30, p);
      y += 30 + p.h + 34;
    });
    html += at(1280 - 64 - pop.w, 246, pop);
    return html;
  },
  "04-any-device": () => {
    const page = img("page-checkin-active");
    const pop = img("popup-active-dark");
    return `<script>document.body.classList.add("dark")</script>`
      + caption("Ask from any device, done in Chrome", "Check in for a flight, book a table or grab an invoice, on sites where you're signed in.")
      + at(64, 178, page) + at(1280 - 44 - pop.w, 150, pop);
  },
  "05-status": () => {
    const light = img("options", 0.9);
    const dark = img("options-dark", 0.9);
    const gap = 40;
    const x = (1280 - light.w - dark.w - gap) / 2;
    return caption("Clear status, light or dark", "See the connection, pause Vixi, or disconnect this browser from its settings.")
      + at(x, 250, light) + at(x + light.w + gap, 250, dark);
  },
};

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  for (const [name, build] of Object.entries(SHOTS)) {
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${CSS}</style></head><body>${build()}</body></html>`);
    await page.evaluate(() => document.fonts.ready);
    const png = await page.screenshot({ type: "png" });
    if (png.readUInt8(25) !== 2) throw new Error(`${name}: PNG colour type ${png.readUInt8(25)} (want 2, RGB without alpha)`);
    writeFileSync(join(HERE, `${name}.png`), png);
    console.log(`wrote store/screenshots/${name}.png`);
  }
} finally {
  await browser.close();
}
