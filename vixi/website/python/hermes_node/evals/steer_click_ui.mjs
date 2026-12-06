// S6 (owner PDF p7) in the web app on the LOCAL stack: does sending a steer while a long command runs ever stop the turn?
// The composer has one button: the arrow sends (with text), the square stops (empty, while Vixi works). After a steer is
// sent the text clears, so the same button under the pointer turns into Stop at once: a second click (double-click, an
// impatient re-click, an automation clicking twice) lands on Stop. Cases, each in a fresh chat running a 25 s command:
//   enter:   type the steer, press Enter                       -> expect the turn to finish (not Stopped)
//   click:   type the steer, click the send button once        -> expect finish
//   dblclick: type the steer, double-click the send button     -> before a fix: "Stopped"
// VIXI_WEB, VIXI_API, EMAIL, OUT. Prints one JSON line per case.
import { createRequire } from "node:module";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium } = require("@playwright/test");
const WEB = process.env.VIXI_WEB, API = process.env.VIXI_API, email = process.env.EMAIL, out = process.env.OUT;
const cases = (process.env.CASES ?? "enter,click,dblclick").split(",");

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
for (const c of cases) {
  await p.goto(`${WEB}/app`);
  const box = p.getByPlaceholder(/ask vixi/i);
  await box.waitFor({ timeout: 400000 });
  const tag = `${c}-${Date.now() % 100000}`;
  await box.fill(`Run the ticker ${tag}\n[[mock:tool terminal {"command": "for i in $(seq 1 60); do echo tick $i; sleep 1; done"}]]`);
  await p.keyboard.press("Enter");
  // wait until the command is running
  await p.waitForSelector("[data-testid=send][data-mode=stop]", { timeout: 120000 });
  // steer only once the command is really running (its terminal card shows), not while the turn is still "Thinking…"
  await p.getByText("for i in $(seq 1 60); do echo tick $i; sleep 1; done", { exact: true }).first().waitFor({ timeout: 240000 }).catch(() => {});
  await p.waitForTimeout(3000);
  const steerBox = p.locator("textarea").last();
  await steerBox.fill(`Steer ${tag}: after it finishes, also say STEER-OK.`);
  const send = p.locator("[data-testid=send]");
  if (c === "enter") await p.keyboard.press("Enter");
  else if (c === "click") await send.click();
  else await send.dblclick();
  // Delivered as a steer (the chip "Vixi will read this at its next step"), not queued as a separate follow-up turn.
  const steered = await p.getByText(/read this at its next step/i).first().waitFor({ timeout: 4000 }).then(() => true, () => false);
  await p.screenshot({ path: `${out}/s6-ui-${c}-after-steer.png` });
  // wait for the turn to end (past a send-button hold, during which the button shows its send face while Vixi works)
  await p.waitForTimeout(2500);
  await p.waitForSelector("[data-testid=send][data-mode=send]", { timeout: 120000 }).catch(() => {});
  await p.waitForTimeout(3000);
  const stopped = await p.locator("[data-testid=stopped]").count();
  const worked = await p.locator("[data-testid=worked-for]").count();
  await p.screenshot({ path: `${out}/s6-ui-${c}-end.png` });
  console.log(JSON.stringify({ case: c, steered, stopped: stopped > 0, finished: worked > 0 }));
}
await b.close();
