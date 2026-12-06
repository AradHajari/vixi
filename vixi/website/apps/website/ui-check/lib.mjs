// Local UI harness for the redesign (mock API + next dev). Not a test suite: drives real chats, samples the DOM, saves evidence.
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
export const BASE = process.env.UI_BASE ?? "http://127.0.0.1:3100";
export const OUT = new URL("../../../docs/ui-redesign/evidence/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
export async function open({ w = 1280, h = 800, mobile = false, video = false, tag = "x" } = {}) {
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 3 : 2,
    ...(video ? { recordVideo: { dir: OUT + "video-" + tag, size: { width: w, height: h } } } : {}),
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  return { browser, context, page, errors };
}
export async function signUp(page) {
  const email = `ui${Date.now()}@example.com`;
  await page.goto(BASE + "/signup");
  await page.getByLabel("Name").fill("Test User");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-horse-42");
  await page.getByRole("button", { name: "Create my Vixi" }).click();
  await page.getByLabel("Message Vixi").waitFor({ timeout: 90000 });
  return email;
}
export async function send(page, text) {
  const box = page.getByLabel("Message Vixi");
  await box.fill(text);
  await page.keyboard.press("Enter");
}
/** Samples caret/spinner counts every `ms` until `until()` or timeout. */
export async function sampleCarets(page, ms = 80, max = +(process.env.UI_MAX ?? 25000)) {
  return page.evaluate(async ({ ms, max }) => {
    const out = { samples: 0, maxCarets: 0, maxSpinners: 0, both: 0, withTool: 0 };
    const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && +cs.opacity > 0.05; };
    const t0 = performance.now();
    while (performance.now() - t0 < max) {
      const carets = [...document.querySelectorAll(".md-caret")].filter(vis).length + [...document.querySelectorAll(".ct-row[data-caret] .ct-caret")].filter(vis).length;
      const spinners = [...document.querySelectorAll(".ct-row[data-status=running] .ct-mark-spin")].filter(vis).length;
      out.samples++; out.maxCarets = Math.max(out.maxCarets, carets); out.maxSpinners = Math.max(out.maxSpinners, spinners);
      if (carets && spinners) out.both++;
      if (document.querySelector(".ct-row[data-caret]")) out.withTool++;
      if (!document.querySelector('[data-role=assistant][data-status=streaming]') && out.samples > 10 && performance.now() - t0 > 1500) break;
      await new Promise((r) => setTimeout(r, ms));
    }
    return out;
  }, { ms, max });
}
