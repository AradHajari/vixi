// Visual check of /app/memory ("What Vixi knows") against the shell dev server. The memory and skills routes are
// answered here from the mock's own store (packages/mock-api/src/memory.ts), so it also works against a mock API
// that was started before that file existed.
// UI_OUT=/path node apps/website/ui-check/pages2-knows.mjs [desk|phone] [light|dark] [only,steps]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { createKnowledgeStore } from "../../../packages/mock-api/src/memory.ts";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5190";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-knows") + "/";
mkdirSync(OUT, { recursive: true });
const form = process.argv[2] ?? "desk";
const theme = process.argv[3] ?? "light";
const only = process.argv[4] ? new Set(process.argv[4].split(",")) : null;
const want = (k) => !only || only.has(k);
const vp = form === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 };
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

// The knowledge routes: "ok" answers from the store, "empty" from a cleared one, "fail" with a 503, "hang" never.
let store = createKnowledgeStore();
let mode = "ok";
await page.route(/\/u\/hermes-cloud\/(memory|skills)(\/[^?]*)?(\?.*)?$/, async (route) => {
  const req = route.request();
  if (mode === "hang") return; // stays pending: the loading state
  if (mode === "fail") return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "instance_unavailable", message: "No route GET /hermes-cloud/memory" } }) });
  const url = new URL(req.url());
  const sub = url.pathname.slice(url.pathname.indexOf("/hermes-cloud") + "/hermes-cloud".length);
  let body = {};
  try { body = req.postDataJSON() ?? {}; } catch {}
  const r = store.call(req.method(), sub, url.searchParams, body);
  if (!r) return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: { code: "not_found", message: "Not found." } }) });
  if (r.raw !== undefined) return route.fulfill({ status: r.status, contentType: r.contentType, body: r.raw, headers: r.disposition ? { "content-disposition": r.disposition } : {} });
  return route.fulfill({ status: r.status, contentType: "application/json", body: JSON.stringify(r.body) });
});
const open = async (tab = "") => { await page.goto(BASE + "/app/memory" + tab); await page.locator("[data-testid=knows-memory], [data-testid=knows-skills]").first().waitFor({ timeout: 30000 }); await page.waitForTimeout(1200); };

await page.goto(BASE + "/signup");
await page.waitForTimeout(1500);
await page.getByLabel("Name").fill("Test User");
await page.getByLabel("Email").fill(`knows${Date.now()}@example.com`);
await page.getByLabel("Password").fill("correct-horse-42");
await page.getByRole("button", { name: "Create my Vixi" }).click();
await page.waitForTimeout(6000);
for (let i = 0; i < 8 && !(await box().isVisible()); i++) { const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first(); if (await b.count()) await b.click().catch(() => {}); await page.waitForTimeout(700); }
try { await box().waitFor({ timeout: 30000 }); } catch (e) { await shot("FAIL-signup"); console.log("errors", JSON.stringify(errors.slice(0, 8))); await browser.close(); process.exit(1); }

await step("memory", async () => {
  await open();
  await shot("01-memory");
  await shot("01b-memory-full", { fullPage: true });
});
await step("collapse", async () => {
  await open();
  await page.locator('[data-path="people"] .kn-head-btn').click(); await page.waitForTimeout(500);
  await shot("02-collapsed");
});
await step("hover", async () => {
  await open();
  const row = page.locator('[data-testid="memory-facts"] li').nth(1);
  if (form === "desk") await row.hover(); else await row.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot("03-row-hover");
});
await step("edit", async () => {
  await open();
  const row = page.locator('[data-testid="memory-facts"] li').nth(1);
  if (form === "desk") await row.hover();
  await row.getByTestId("fact-edit").click(); await page.waitForTimeout(500);
  await shot("04-row-edit");
  await page.getByTestId("fact-input").fill("Works as a product designer at a small studio in Gastown");
  await page.getByRole("button", { name: /^save$/i }).click(); await page.waitForTimeout(900);
  await shot("04b-row-saved");
});
await step("more", async () => {
  await open();
  await page.getByTestId("memory-more").click(); await page.waitForTimeout(450);
  await shot("05-more-menu");
  await page.keyboard.press("Escape"); await page.waitForTimeout(250);
  await page.getByTestId("node-more").nth(1).click(); await page.waitForTimeout(450);
  await shot("05b-node-menu");
  await page.keyboard.press("Escape");
});
await step("search", async () => {
  await open();
  await page.getByTestId("memory-search").fill("dana"); await page.waitForTimeout(900);
  await shot("06-search-hits");
  await page.getByTestId("memory-search").fill("zeppelin"); await page.waitForTimeout(900);
  await shot("06b-search-none");
});
await step("skills", async () => {
  await open("?tab=skills");
  await shot("07-skills");
  await page.getByTestId("skills-learned-filter").click(); await page.waitForTimeout(500);
  await shot("07c-skills-learned");
  await page.getByTestId("skills-search").fill("zeppelin"); await page.waitForTimeout(400);
  await shot("07d-skills-none");
  await page.getByTestId("skills-search").fill(""); await page.getByTestId("skills-learned-filter").click(); await page.waitForTimeout(300);
  await page.locator('[data-path="productivity/meeting-notes"]').click(); await page.waitForTimeout(900);
  await shot("08-skill-open");
  await page.getByTestId("skill-edit").click(); await page.waitForTimeout(500);
  await shot("08b-skill-edit");
  await open("?tab=skills"); await shot("07b-skills-full", { fullPage: true });
});
await step("reset", async () => {
  await open();
  await page.getByTestId("reset-open").scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
  await shot("09-reset-row");
  await page.getByTestId("reset-open").click(); await page.waitForTimeout(600);
  await page.getByTestId("reset-typed").fill("RESET"); await page.waitForTimeout(200);
  await shot("09b-reset-confirm");
  await page.getByTestId("reset-confirm").click(); await page.waitForTimeout(1500);
  await shot("09c-after-reset");
  store = createKnowledgeStore();
});
await step("add", async () => {
  await open();
  await page.getByTestId("memory-add").click(); await page.waitForTimeout(600);
  await page.getByTestId("add-fact").fill("Dana's birthday is 2 June");
  await shot("10-add");
});
await step("empty", async () => {
  store.clear();
  await open(); await shot("11-empty");
  await open("?tab=skills"); await shot("11b-skills-empty");
  store = createKnowledgeStore();
});
await step("loading", async () => {
  mode = "hang";
  await page.goto(BASE + "/app/memory"); await page.getByTestId("knows-memory").waitFor({ timeout: 30000 }); await page.waitForTimeout(500); await shot("12-loading");
  await page.waitForTimeout(1500); await shot("12b-loading-slow");
  await page.goto(BASE + "/app/memory?tab=skills"); await page.getByTestId("knows-skills").waitFor({ timeout: 30000 }); await page.waitForTimeout(500); await shot("12c-skills-loading");
  mode = "ok";
});
await step("error", async () => {
  mode = "fail";
  await open(); await shot("13-error");
  mode = "ok";
});
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
