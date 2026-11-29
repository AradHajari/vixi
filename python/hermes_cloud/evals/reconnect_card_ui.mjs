// S9/S10: the chat's Reconnect card for a stale paired Chrome, and what one tap on it opens, in light and dark at desktop
// and phone widths (local stack; account from stale_chrome_local.py --keep). VIXI_WEB, VIXI_API, EMAIL, OUT, DEV_KEY.
import { createRequire } from "node:module";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium } = require("@playwright/test");
const WEB = process.env.VIXI_WEB, API = process.env.VIXI_API, email = process.env.EMAIL, out = process.env.OUT;

async function signin(p) {
  await p.goto(`${WEB}/signin`);
  await p.getByRole("tab", { name: /email code/i }).or(p.getByRole("button", { name: /email code/i })).first().click();
  await p.waitForTimeout(800);
  await p.locator("input[type=email]:visible").first().fill(email);
  await p.locator("button[type=submit]:visible").first().click();
  await p.waitForTimeout(2500);
  const s = await (await fetch(`${API}/v1/auth/magic/start`, { method: "POST", headers: { "content-type": "application/json", "x-hermes-dev-key": process.env.DEV_KEY ?? "local" }, body: JSON.stringify({ email }) })).json();
  const inputs = p.locator("input");
  if ((await inputs.count()) >= 6) { await inputs.first().click(); await p.keyboard.type(s.devCode); } else await inputs.last().fill(s.devCode);
  await p.keyboard.press("Enter").catch(() => {});
  await p.waitForURL((u) => u.pathname.startsWith("/app"), { timeout: 120000 });
}

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 860 } });
const p = await ctx.newPage();
await signin(p);
await p.getByText("Ways to connect Chrome").first().click();
const card = p.locator("[data-testid=connect-card][data-connection=chrome]").first();
await card.waitFor({ timeout: 120000 });
const res = { title: await card.locator("[data-testid=connect-title]").innerText(), sub: await card.locator("[data-testid=connect-sub]").innerText().catch(() => null),
  button: await card.locator("[data-testid=connect-button]").innerText().catch(() => null) };
for (const [w, h, tag] of [[1280, 860, "desktop"], [390, 844, "phone"]]) {
  for (const scheme of ["light", "dark"]) {
    await p.setViewportSize({ width: w, height: h });
    await p.emulateMedia({ colorScheme: scheme });
    await card.scrollIntoViewIfNeeded();
    await p.waitForTimeout(600);
    await p.screenshot({ path: `${out}/reconnect-card-${tag}-${scheme}.png` });
  }
}
await p.setViewportSize({ width: 1280, height: 860 });
await card.locator("[data-testid=connect-button]").click();
await p.waitForTimeout(4000);
res.dialog = (await p.locator("[role=dialog]").first().innerText().catch(() => "")).slice(0, 600);
await p.screenshot({ path: `${out}/reconnect-card-tap-dialog.png` });
console.log(JSON.stringify(res));
await b.close();
