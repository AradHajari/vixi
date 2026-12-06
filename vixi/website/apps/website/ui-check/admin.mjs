// Screenshots of the admin console (apps/admin) against the local mock API. Shopify endpoints are stubbed here.
// ADMIN_BASE=http://127.0.0.1:5197 UI_OUT=/path node apps/website/ui-check/admin.mjs [light|dark]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.ADMIN_BASE ?? "http://127.0.0.1:5197";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-admin") + "/";
mkdirSync(OUT, { recursive: true });
const theme = process.argv[2] ?? "light";
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: theme });
await context.addInitScript((t) => { try { localStorage.setItem("hermes-admin.theme", t); } catch {} }, theme);
const page = await context.newPage();
page.on("pageerror", (e) => console.log("pageerror:", e.message));
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const overview = {
  stores: { connected: 12, needsAttention: 2, disconnected: 1, total: 15 },
  agents: { claude_code: { connected: 3, total: 4 }, codex: { connected: 1, total: 2 } },
  openApprovals: 3, changes24h: { hermes: 41, claude_code: 12, codex: 4, user: 2 }, highRisk24h: 1,
  failedDisconnected: [
    { storeId: "s1", userId: "u1", email: "maya@example.com", shop: "maya-ceramics.myshopify.com", state: "needs_attention", lastCheckAt: ago(14), lastCheckError: "Token was revoked in the Shopify admin" },
    { storeId: "s2", userId: "u2", email: "leo@example.com", shop: "leo-bikes.myshopify.com", state: "disconnected", lastCheckAt: ago(190), lastCheckError: null },
  ],
};
const detail = {
  user: { id: "u1", email: "maya@example.com", name: "Maya" },
  stores: [{ id: "s1", shop: "maya-ceramics.myshopify.com", name: "Maya Ceramics", state: "needs_attention", installKind: "oauth", isDefault: true, approvalMode: "ask_first", confirmHighRisk: true, plan: "basic", lastCheckAt: ago(14), lastCheckError: "Token was revoked in the Shopify admin" }],
  agents: [
    { id: "a1", shop: null, kind: "claude_code", label: "MacBook", tokenPrefix: "vx_8f2a", lastSeenAt: ago(3), lastToolName: "products_update", revokedAt: null, connected: true },
    { id: "a2", shop: null, kind: "codex", label: "Studio", tokenPrefix: "vx_11c0", lastSeenAt: ago(900), lastToolName: null, revokedAt: null, connected: false },
  ],
  changes: [
    { id: "c1", shop: "maya-ceramics", seq: 3, client: { kind: "hermes", label: "Chat" }, title: "Lower the price of 12 mugs by 10%", risk: "high", status: "pending", createdAt: ago(5) },
    { id: "c2", shop: "maya-ceramics", seq: 2, client: { kind: "claude_code", label: "Claude Code" }, title: "Rewrite product descriptions for the spring collection", risk: "low", status: "completed", createdAt: ago(80) },
    { id: "c3", shop: "maya-ceramics", seq: 1, client: { kind: "codex", label: "Codex" }, title: "Change theme footer", risk: "low", status: "denied", createdAt: ago(300) },
  ],
  codingTasks: [{ id: "t1", shop: null, title: "Add a size guide section to the product page", status: "claimed", claimedBy: { kind: "claude_code", label: "MacBook" }, error: null, createdAt: ago(20) }],
};
await page.route(/\/v1\/admin\/shopify(\/|$|\?)/, (r) => {
  if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
  return r.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify(/\/users\//.test(r.request().url()) ? detail : overview) });
});
const shot = async (name) => { await page.waitForTimeout(700); await page.screenshot({ path: `${OUT}${name}-${theme}.png` }); console.log("shot", name); };
const step = async (name, fn) => { try { await fn(); } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} } };

try {
  await page.goto(BASE);
  await page.getByRole("button", { name: "Sign in" }).waitFor({ timeout: 20000 });
  await shot("00-signin");
  await page.locator('input[type="email"]').fill(process.env.ADMIN_EMAIL ?? "admin@hermes.test");
  await page.locator('input[type="password"]').fill(process.env.ADMIN_PASSWORD ?? "admin-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByTestId("whoami").waitFor({ timeout: 20000 });
  await step("overview", async () => { await shot("01-overview"); });
  await step("users", async () => { await page.goto(BASE + "/#/users"); await page.getByRole("table").waitFor({ timeout: 10000 }); await shot("02-users"); });
  await step("instances", async () => {
    await page.goto(BASE + "/#/instances"); await page.getByRole("table").waitFor({ timeout: 10000 }); await shot("03-instances");
    await page.getByRole("button", { name: "Restart" }).first().click(); await shot("04-instances-confirm");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Logs" }).first().click(); await shot("05-instances-logs");
    await page.keyboard.press("Escape");
  });
  await step("shopify", async () => {
    await page.goto(BASE + "/#/shopify"); await page.getByRole("table").waitFor({ timeout: 10000 }); await shot("06-shopify");
    await page.getByRole("button", { name: "Open" }).first().click(); await page.getByTestId("shopify-user").waitFor(); await shot("07-shopify-user");
    await page.keyboard.press("Escape");
  });
  await step("alerts", async () => { await page.goto(BASE + "/#/alerts"); await shot("08-alerts"); });
} finally {
  await browser.close();
}
