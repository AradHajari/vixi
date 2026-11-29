// S11 (owner PDF p2) in the web app on the LOCAL stack, mock model: is a follow-up ever left at "Thinking…" while
// background helpers finish around it? The server side passes (followup_bg_local.py); this drives the real web chat.
// Per delay d (DELAYS, seconds): a fresh chat whose first turn starts two background helpers (each answers after
// HELPER_MS) and ends; d s later a follow-up is typed whose answer takes FOLLOW_MS, so the helpers finish before,
// during or after it. Checks: the follow-up's answer text shows, "Thinking…" is gone and the composer is back to Send
// within BUDGET_S. VIXI_WEB, VIXI_API, EMAIL, OUT. One JSON line per delay, screenshots in OUT.
import { createRequire } from "node:module";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium } = require("@playwright/test");
const WEB = process.env.VIXI_WEB, API = process.env.VIXI_API, email = process.env.EMAIL, out = process.env.OUT;
const delays = (process.env.DELAYS ?? "0,3,6,9").split(",").map(Number);
const HELPER_MS = 6000, FOLLOW_MS = 5000, BUDGET_S = Number(process.env.BUDGET_S ?? 90);
const steps = (...s) => `[[mock:steps ${JSON.stringify(s)}]]`;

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
  await p.waitForURL((u) => u.pathname.startsWith("/app"), { timeout: 120000 })
    .catch(async (e) => { await p.screenshot({ path: `${out}/signin-failed.png` }); throw e; });
}

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: "dark" });
const p = await ctx.newPage();
await signin(p);
for (const d of delays) {
  await p.goto(`${WEB}/app`);
  const box = p.getByPlaceholder(/ask vixi/i);
  await box.waitFor({ timeout: 180000 }).catch(async (e) => { await p.screenshot({ path: `${out}/s11-ui-noinput.png` }); throw e; });
  const tag = `D${d}-${Date.now() % 100000}`;
  await box.fill(`Compare two mice with helpers ${tag}\n` + steps(
    { tool: "delegate_task", input: { tasks: [
      { goal: steps({ text: `H1-DONE-${tag}`, sleep_ms: HELPER_MS }) },
      { goal: steps({ text: `H2-DONE-${tag}`, sleep_ms: HELPER_MS }) }] } },
    { text: `STARTED-${tag}` }));
  await p.keyboard.press("Enter");
  // a team-size question card (Free plan) gets its first choice
  const t0 = Date.now();
  let started = false;
  while (Date.now() - t0 < BUDGET_S * 1000 && !started) {
    started = (await p.getByText(`STARTED-${tag}`, { exact: true }).count()) > 0;
    const choice = p.locator("[data-testid=ask-choice], [data-testid=choice]").first();
    if (!started && (await choice.count())) await choice.click().catch(() => {});
    await p.waitForTimeout(500);
  }
  await p.waitForSelector("[data-testid=send]:not([data-mode=stop])", { timeout: 60000 }).catch(() => {});
  await p.waitForTimeout(d * 1000);
  const box2 = p.locator("textarea").last();
  await box2.fill(`i want it a bit bigger with side buttons ${tag}\n` + steps({ text: `F1-ANSWER-${tag}`, sleep_ms: FOLLOW_MS }));
  const s0 = Date.now();
  await p.keyboard.press("Enter");
  let answered = false, thinking = true, idle = false;
  while (Date.now() - s0 < BUDGET_S * 1000) {
    answered = (await p.getByText(`F1-ANSWER-${tag}`, { exact: true }).count()) > 0;
    thinking = (await p.getByText(/^Thinking/).count()) > 0;
    idle = (await p.locator("[data-testid=send][data-mode=stop]").count()) === 0;
    if (answered && !thinking && idle) break;
    await p.waitForTimeout(500);
  }
  const bg = await p.getByText(/finished in background/i).count();
  await p.screenshot({ path: `${out}/s11-ui-d${d}.png` });
  console.log(JSON.stringify({ delay: d, started, answered, thinking_left: thinking, idle, bg_badge: bg > 0, s: Math.round((Date.now() - s0) / 100) / 10 }));
}
await b.close();
