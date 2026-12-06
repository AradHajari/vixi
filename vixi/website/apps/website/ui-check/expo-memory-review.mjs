// Screenshots of the memory review on the phone app (Expo web build, apps/mobile): offer card, preparing, suggestions,
// one unticked, applied, the archive reason, and the row that reopens it.
//   Server: (cd apps/mobile && HERMES_API_URL=http://127.0.0.1:4710 HERMES_EDGE_URL=http://127.0.0.1:4711 npx expo start --web --port 8197)
//   UI_OUT=/path node apps/website/ui-check/expo-memory-review.mjs light|dark
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.EXPO_BASE ?? "http://localhost:8197";
const API = process.env.MOCK_API ?? "http://127.0.0.1:4710";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-expo-review") + "/";
mkdirSync(OUT, { recursive: true });
const theme = process.argv[2] ?? "light";
const browser = await chromium.launch();
const errors = [];
const fails = [];
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: theme });
const r = await fetch(`${API}/v1/auth/signup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `exporev${Date.now()}@example.com`, password: "correct-horse-42", name: "Test User", device: { name: "expo", platform: "web", publicKey: "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopq" } }) });
const a = await r.json();
const tokens = JSON.stringify({ accessToken: a.accessToken, refreshToken: a.refreshToken, deviceId: a.device.id, expiresAt: Date.now() + a.expiresIn * 1000 });
await context.addInitScript((t) => { try { localStorage.setItem("hermes.tokens", t); } catch {} }, tokens);
await context.addInitScript(() => { console.error = () => {}; console.warn = () => {}; });
const page = await context.newPage();
const { createKnowledgeStore } = await import("../../../packages/mock-api/src/memory.ts");
const store = createKnowledgeStore();
await page.route(/\/hermes-cloud\/(memory|skills)/, async (route) => {
  const req = route.request();
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
  if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  const u = new URL(req.url());
  let b = {}; try { b = JSON.parse(req.postData() || "{}"); } catch {}
  const rep = store.call(req.method(), u.pathname.slice(u.pathname.indexOf("/hermes-cloud") + 13), u.searchParams, b);
  if (!rep) return route.fulfill({ status: 404, headers: cors, contentType: "application/json", body: JSON.stringify({ error: { code: "not_found", message: "No route" } }) });
  return route.fulfill({ status: rep.status, headers: cors, contentType: rep.contentType ?? "application/json", body: rep.raw ?? JSON.stringify(rep.body) });
});
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 300)));
const shot = async (name) => { await page.screenshot({ path: `${OUT}m${name}-${theme}.png` }); console.log("shot", name); };
const step = async (name, fn) => { try { await fn(); } catch (e) { fails.push(name); console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} } };
const tid = (id) => page.locator(`[data-testid="${id}"]`);
const wait = (ms) => page.waitForTimeout(ms);

await page.goto(BASE + "/"); await wait(5000);
for (let i = 0; i < 6; i++) {
  const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first();
  if (!(await b.count()) || !(await b.isVisible().catch(() => false))) break;
  await b.click().catch(() => {}); await wait(800);
}
await step("offer", async () => { await page.goto(BASE + "/knows"); await tid("knows-review-offer").waitFor({ timeout: 20000 }); await wait(800); await shot("1-offer"); });
await step("running", async () => { await tid("knows-review-start").click(); await tid("knows-review-running").waitFor({ timeout: 5000 }); await wait(400); await shot("2-running"); });
await step("list", async () => { await tid("knows-review-list").waitFor({ timeout: 8000 }); await wait(800); await shot("3-suggestions"); });
await step("untick", async () => { await tid("knows-review-check-r4").scrollIntoViewIfNeeded(); await tid("knows-review-check-r4").click(); await wait(400); await shot("4-one-unticked"); });
await step("apply", async () => {
  await tid("knows-review-apply").click(); await wait(1200); await shot("5-applied");
  const live = JSON.stringify(store.call("GET", "/memory", new URLSearchParams(), {}).body);
  if (!live.includes("Preparing the Q4 board deck")) throw new Error("dismissed removal was applied");
  if (live.includes("Lives in Toronto")) throw new Error("resolve did not retire the older fact");
});
await step("archive", async () => { await tid("knows-archive-open").scrollIntoViewIfNeeded(); await tid("knows-archive-open").click(); await tid("knows-archive").waitFor(); await wait(900); await shot("6-archive"); });
console.log("errors", JSON.stringify(errors.slice(0, 6)));
console.log("fails", JSON.stringify(fails));
await browser.close();
