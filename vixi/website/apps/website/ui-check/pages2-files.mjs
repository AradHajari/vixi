// Files page states for visual review, against the local mock API + shell dev server.
// UI_OUT=/path node apps/website/ui-check/pages2-files.mjs [desk|phone] [light|dark] [only,steps]
// Steps: empty, loading, error, content (grid, list, hover, select, sort, menu, nomatch, drop).
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { deflateSync } from "node:zlib";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5190";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-files") + "/";
mkdirSync(OUT, { recursive: true });
const form = process.argv[2] ?? "desk";
const theme = process.argv[3] ?? "light";
const only = process.argv[4] ? new Set(process.argv[4].split(",")) : null;
const want = (k) => !only || only.has(k);
const vp = form === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 };

// ---- sample files: real PNGs (two-colour diagonal gradients), a one-page PDF, text and CSV
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, "ascii"), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
function png(a, b, w = 320, h = 240) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = (x / w + y / h) / 2, i = y * (w * 3 + 1) + 1 + x * 3;
    for (let k = 0; k < 3; k++) raw[i + k] = Math.round(a[k] + (b[k] - a[k]) * t);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function pdf(text) {
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>", `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let out = "%PDF-1.4\n"; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
const SAMPLES = [
  { name: "Lisbon rooftop.png", mimeType: "image/png", buffer: png([255, 190, 120], [240, 90, 110]) },
  { name: "Q3 budget.csv", mimeType: "text/csv", buffer: Buffer.from("month,spend\nJul,1200\nAug,980\nSep,1430\n") },
  { name: "Lease agreement 2026 signed final.pdf", mimeType: "application/pdf", buffer: pdf("Lease agreement") },
  { name: "Team offsite.png", mimeType: "image/png", buffer: png([120, 200, 255], [90, 80, 245], 400, 300) },
  { name: "meeting-notes.txt", mimeType: "text/plain", buffer: Buffer.from("Notes from Monday.\n".repeat(40)) },
  { name: "Logo sketch.png", mimeType: "image/png", buffer: png([30, 30, 40], [250, 80, 70], 300, 300) },
  { name: "Invoice 1042.pdf", mimeType: "application/pdf", buffer: pdf("Invoice 1042") },
  { name: "Garden plan.png", mimeType: "image/png", buffer: png([170, 230, 170], [40, 140, 110]) },
];

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: vp, isMobile: form === "phone", hasTouch: form === "phone", deviceScaleFactor: 2, colorScheme: theme });
await context.addInitScript((t) => { try { localStorage.setItem("hermes:theme", t); } catch {} }, theme);
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300)); });
const tag = `${form}-${theme}`;
const shot = async (name, opts = {}) => { await page.screenshot({ path: `${OUT}${name}-${tag}.png`, ...opts }); console.log("shot", name); };
const step = async (name, fn) => { if (!want(name)) return; try { await fn(); } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} } };
const box = () => page.getByLabel("Message Vixi");
const LIST = /\/hermes-cloud\/files(\?[^/]*)?$/;
const files = async () => { await page.goto(BASE + "/app/files"); await page.getByTestId("files-upload").waitFor({ timeout: 30000 }); await page.waitForTimeout(1200); };
const tiles = () => page.getByTestId("files-tile");

try {
  await page.goto(BASE + "/signup");
  await page.waitForTimeout(1500);
  await page.getByLabel("Name").fill("Test User");
  await page.getByLabel("Email").fill(`files${Date.now()}@example.com`);
  await page.getByLabel("Password").fill("correct-horse-42");
  await page.getByRole("button", { name: "Create my Vixi" }).click();
  await page.waitForTimeout(6000);
  for (let i = 0; i < 8 && !(await box().isVisible()); i++) { const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first(); if (await b.count()) await b.click().catch(() => {}); await page.waitForTimeout(700); }
  await box().waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);

  await step("empty", async () => { await files(); await shot("01-empty"); });

  await step("loading", async () => {
    await page.route(LIST, async (r) => { if (r.request().method() !== "GET") return r.continue(); await new Promise((d) => setTimeout(d, 4000)); await r.continue().catch(() => {}); });
    await page.goto(BASE + "/app/files"); await page.waitForTimeout(1500); await shot("02-loading");
    await page.evaluate(() => localStorage.setItem("vixi:files-view", "list"));
    await page.goto(BASE + "/app/files"); await page.waitForTimeout(1500); await shot("02b-loading-list");
    await page.evaluate(() => localStorage.removeItem("vixi:files-view"));
    await page.unroute(LIST);
  });

  await step("error", async () => {
    await page.route(LIST, (r) => (r.request().method() === "GET" ? r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "The files service did not answer." } }) }) : r.continue()));
    await page.goto(BASE + "/app/files"); await page.waitForTimeout(2500); await shot("03-error");
    await page.unroute(LIST);
  });

  await step("content", async () => {
    // Files made by Vixi: the mock's files scenario (an attachment in chat makes report.pdf and chart.png).
    try {
      await page.goto(BASE + "/app"); await box().waitFor({ timeout: 30000 });
      await page.getByTestId("composer-file-input").setInputFiles([{ name: "brief.txt", mimeType: "text/plain", buffer: Buffer.from("Please summarise.\n") }]);
      await page.waitForTimeout(2000);
      await box().fill("Summarise this"); await page.keyboard.press("Enter");
      await page.waitForTimeout(6000);
    } catch (e) { console.log("chat files scenario skipped", String(e).split("\n")[0]); }
    await files();
    await page.getByTestId("files-upload-input").setInputFiles(SAMPLES);
    await tiles().nth(SAMPLES.length - 1).waitFor({ timeout: 30000 });
    await page.waitForTimeout(6000); // upload toasts leave
    await page.goto(BASE + "/app/files"); await tiles().first().waitFor({ timeout: 30000 }); await page.waitForTimeout(250);
    await shot("10a-grid-arriving");
    await page.waitForTimeout(1500);
    await shot("10-grid");
    if (form === "desk") { await tiles().nth(1).hover(); await page.waitForTimeout(400); await shot("11-grid-hover"); }

    // Selection + bulk bar
    const checks = page.getByTestId("files-select");
    const top = async (n) => console.log("title top", n, await page.locator("h1").first().evaluate((el) => Math.round(el.getBoundingClientRect().top)), "first tile top", await tiles().first().evaluate((el) => Math.round(el.getBoundingClientRect().top)));
    await top("grid");
    if (form === "phone") { await page.getByTestId("files-more").nth(0).click(); await page.getByTestId("files-menu-select").click(); await page.waitForTimeout(300); }
    else await checks.nth(0).click();
    await checks.nth(2).click(); await tiles().nth(3).click(); // in select mode a tile click selects too
    await page.waitForTimeout(600); await shot("12-select"); await top("selected");
    await page.getByRole("button", { name: "Clear selection" }).click(); await page.waitForTimeout(400);

    // Sort menu, then by name
    await page.getByTestId("files-sort").click(); await page.waitForTimeout(450); await shot("13-sort-menu");
    await page.getByTestId("files-sort-name").click(); await page.waitForTimeout(700); await shot("14-sorted-name"); await top("sorted");
    await page.getByTestId("files-sort").click(); await page.getByTestId("files-sort-newest").click(); await page.waitForTimeout(400);

    // A file's own menu
    await page.getByTestId("files-more").nth(form === "phone" ? 2 : 1).click(); await page.waitForTimeout(450); await shot("15-file-menu");
    await page.keyboard.press("Escape"); await page.waitForTimeout(300);

    // Filters
    await page.getByTestId("files-filter-images").click(); await page.waitForTimeout(900); await shot("16-filter-images"); await top("filtered");
    await page.getByTestId("files-filter-vixi").click(); await page.waitForTimeout(900); await shot("17-filter-vixi");
    await page.getByTestId("files-filter-all").click();
    await page.getByTestId("files-search").fill("zebra"); await page.waitForTimeout(1000); await shot("18-no-results");
    await page.getByTestId("files-search").fill(""); await page.waitForTimeout(500);

    // List view, with a selection
    await page.getByTestId("files-view-list").click(); await page.waitForTimeout(800); await shot("20-list"); await top("list");
    await checks.nth(1).click(); await checks.nth(2).click(); await page.waitForTimeout(600); await shot("21-list-select");
    await page.getByTestId("files-more").nth(0).click(); await page.waitForTimeout(450); await shot("22-list-menu");
    await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Clear selection" }).click().catch(() => {});
    await page.getByTestId("files-view-grid").click(); await page.waitForTimeout(600);

    // Drop overlay
    await page.locator(".fp-frame").evaluate((el) => {
      const dt = new DataTransfer(); dt.items.add(new File(["x"], "drop.txt", { type: "text/plain" }));
      el.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
    });
    await page.waitForTimeout(600); await shot("30-drop");
    await page.locator(".fp-frame").evaluate((el) => el.dispatchEvent(new DragEvent("dragleave", { bubbles: true, relatedTarget: null })));
    await page.waitForTimeout(400);

    // The existing viewer still opens
    await tiles().first().click(); await page.waitForTimeout(1500);
    console.log("viewer open:", await page.locator(".files-preview[role=dialog]").count());
    await shot("31-viewer");
    await page.keyboard.press("Escape");
    const sx = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log("horizontal overflow px:", sx);
  });
} finally {
  console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
  await browser.close();
}
