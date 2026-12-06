// Visual check of the memory review (F3) on /app/memory against the shell dev server: the offer card, preparing,
// suggestions (one per kind; only the rules' duplicate pre-ticked), the user ticks two, "keep the other", applied (toast + archive reasons), tidy, start failed.
// The knowledge routes are answered here from packages/mock-api/src/memory.ts (as in pages2-knows.mjs).
// UI_OUT=/path [UI_LOCALE=ar] node apps/website/ui-check/memory-review.mjs [desk|phone] [light|dark]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { createKnowledgeStore } from "../../../packages/mock-api/src/memory.ts";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5190";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-memory-review") + "/";
mkdirSync(OUT, { recursive: true });
const form = process.argv[2] ?? "desk";
const theme = process.argv[3] ?? "light";
const vp = form === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: vp, isMobile: form === "phone", hasTouch: form === "phone", deviceScaleFactor: 2, colorScheme: theme });
await context.addInitScript((t) => { try { localStorage.setItem("hermes:theme", t); } catch {} }, theme);
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300)); });
const tag = `${form}-${theme}${process.env.UI_LOCALE ? "-" + process.env.UI_LOCALE : ""}`;
const shot = async (name, opts = {}) => { await page.screenshot({ path: `${OUT}${name}-${tag}.png`, ...opts }); console.log("shot", name); };
const fails = [];
const step = async (name, fn) => { try { await fn(); } catch (e) { fails.push(name); console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} } };
const box = () => page.getByLabel("Message Vixi");

let store = createKnowledgeStore();
let failStart = false;
await page.route(/\/u\/hermes-cloud\/(memory|skills)(\/[^?]*)?(\?.*)?$/, async (route) => {
  const req = route.request();
  const url = new URL(req.url());
  const sub = url.pathname.slice(url.pathname.indexOf("/hermes-cloud") + "/hermes-cloud".length);
  let body = {};
  try { body = req.postDataJSON() ?? {}; } catch {}
  if (failStart && req.method() === "POST" && sub === "/memory/review") return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "instance_unavailable", message: "Vixi is waking up." } }) });
  const r = store.call(req.method(), sub, url.searchParams, body);
  if (!r) return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: { code: "not_found", message: "Not found." } }) });
  if (r.raw !== undefined) return route.fulfill({ status: r.status, contentType: r.contentType, body: r.raw });
  return route.fulfill({ status: r.status, contentType: "application/json", body: JSON.stringify(r.body) });
});
const open = async () => { await page.goto(BASE + "/app/memory"); await page.locator("[data-testid=knows-memory]").first().waitFor({ timeout: 30000 }); await page.waitForTimeout(1000); };
const dialog = () => page.getByRole("dialog");

await page.goto(BASE + "/signup");
await page.waitForTimeout(1500);
await page.getByLabel("Name").fill("Test User");
await page.getByLabel("Email").fill(`review${Date.now()}@example.com`);
await page.getByLabel("Password").fill("correct-horse-42");
await page.getByRole("button", { name: "Create my Vixi" }).click();
await page.waitForTimeout(6000);
for (let i = 0; i < 8 && !(await box().isVisible()); i++) { const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first(); if (await b.count()) await b.click().catch(() => {}); await page.waitForTimeout(700); }
try { await box().waitFor({ timeout: 30000 }); } catch { await shot("FAIL-signup"); console.log("errors", JSON.stringify(errors.slice(0, 8))); await browser.close(); process.exit(1); }
// UI_LOCALE: sign up in English (the labels above), then switch the app's language (RTL, long German/Russian strings)
if (process.env.UI_LOCALE) await page.evaluate((l) => localStorage.setItem("vixi:locale", l), process.env.UI_LOCALE);

await step("offer", async () => {
  await open();
  await page.getByTestId("review-offer").waitFor();
  await shot("01-offer");
});
await step("running", async () => {
  await page.getByTestId("review-start").click();
  await page.getByTestId("review-running").waitFor({ timeout: 5000 });
  await shot("02-running");
});
await step("proposals", async () => {
  await page.getByTestId("review-list").waitFor({ timeout: 8000 });
  await page.waitForTimeout(600);
  await shot("03-proposals");
  const n = await page.getByTestId("review-item").count();
  if (n !== 4) throw new Error(`expected 4 suggestions, saw ${n}`);
});
await step("tick", async () => {
  // Only the rules' duplicate starts ticked: removals, corrections and keep-the-newer wait for the user's own tick.
  const first = await page.getByTestId("review-apply").innerText();
  if (!/1/.test(first)) throw new Error(`apply label at start ${first}`);
  for (const kind of ["resolve", "update"]) await page.locator(`[data-testid=review-item][data-kind=${kind}] [data-testid=review-check]`).click();
  await page.waitForTimeout(300);
  const label = await page.getByTestId("review-apply").innerText();
  if (!/3/.test(label)) throw new Error(`apply label ${label}`);
  await shot("04-user-ticked");
});
await step("swap", async () => {
  await page.getByTestId("review-swap").click();
  await page.waitForTimeout(500);
  const keep = await page.locator("[data-kind=resolve] .mr-keep").innerText();
  if (!/Toronto/.test(keep)) throw new Error(`kept ${keep}`);
  await page.getByTestId("review-swap").click();   // back: keep Vancouver
  await page.waitForTimeout(400);
  await shot("05-after-swap-back");
});
await step("applied", async () => {
  await page.getByTestId("review-apply").click();
  await dialog().waitFor({ state: "hidden", timeout: 5000 });
  await page.waitForTimeout(500);
  await shot("06-applied-toast");
  if (await page.getByTestId("review-offer").isVisible()) throw new Error("offer still shown after apply");
  // The removal was never ticked, so it was dismissed: still in memory.
  const live = JSON.stringify(store.call("GET", "/memory", new URLSearchParams(), {}).body);
  if (!live.includes("Preparing the Q4 board deck")) throw new Error("dismissed removal was applied");
  if (live.includes("Lives in Toronto")) throw new Error("resolve did not retire the older fact");
});
await step("archive", async () => {
  await page.getByTestId("memory-archive-open").click();
  await page.getByTestId("memory-archive").waitFor({ timeout: 5000 });
  await page.waitForTimeout(400);
  await shot("07-archive-reasons");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
});
await step("tidy", async () => {
  await page.getByTestId("memory-more").click();
  await page.getByTestId("review-menu").click();
  await dialog().waitFor();
  await page.waitForTimeout(600);
  await shot("08-menu-reopen");
  await page.keyboard.press("Escape");
});
await step("failed", async () => {
  store = createKnowledgeStore();
  failStart = true;
  await open();
  await page.getByTestId("review-start").click();
  await page.waitForTimeout(800);
  await shot("09-start-failed");
  failStart = false;
});
console.log("errors", JSON.stringify(errors.slice(0, 8)));
console.log("fails", JSON.stringify(fails));
await browser.close();
