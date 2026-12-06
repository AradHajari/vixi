// Screenshot runner for the Pages lane (Settings, Connections, Devices, Payments, Billing, Usage, sign-in).
// UI_OUT=/path node apps/website/ui-check/pages1.mjs desk|phone light|dark <group> [step,step]
// Groups live next to this file as pages1-<group>.mjs and export `run(ctx)`; a group that exports `signedOut = true`
// starts on a fresh browser without an account (the sign-in screens).
// Take the lock first: mkdir /tmp/vixi-ui-shot.lock (and rmdir it after).
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5190";
const API = process.env.UI_API ?? "http://127.0.0.1:4710";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-pages1") + "/";
mkdirSync(OUT, { recursive: true });
const form = process.argv[2] ?? "desk";
const theme = process.argv[3] ?? "light";
const group = process.argv[4] ?? "settings";
const only = process.argv[5] ? new Set(process.argv[5].split(",")) : null;
const want = (k) => !only || only.has(k);
const vp = form === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const mod = await import(`./pages1-${group}.mjs`);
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
const email = `pages1-${Date.now()}@example.com`;
const password = "correct-horse-42";
/** Opens an app route and waits for it to settle. */
const go = async (path, wait = 1500) => { await page.goto(BASE + path); await page.waitForTimeout(wait); };
/** Calls the mock API as the signed-in user (same cookies as the page). */
const api = (path, init = {}) => page.evaluate(async ([p, i]) => { const r = await fetch(p, { credentials: "include", headers: { "content-type": "application/json" }, ...i }); return { status: r.status, body: await r.text() }; }, [path, init]);

try {
  if (!mod.signedOut) {
    await page.goto(BASE + "/signup");
    await page.waitForTimeout(1200);
    await page.getByLabel("Name").fill("Test User");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Create my Vixi" }).click();
    await page.waitForTimeout(5000);
    for (let i = 0; i < 8 && !(await box().isVisible()); i++) { const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first(); if (await b.count()) await b.click().catch(() => {}); await page.waitForTimeout(700); }
    await box().waitFor({ timeout: 30000 });
  }
  await mod.run({ page, context, browser, shot, step, go, api, want, form, theme, BASE, API, OUT, email, password, phone: form === "phone" });
} finally {
  console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
  await browser.close();
}
