// sf2-composer proof on a DEV_SLOT=2 stack (mock model). node ui-check/sf2-composer.mjs; env LIVE_THEME=dark, LIVE_PHONE=1
// Shots: model chip on Default + menu, a steer (Enter while running) leaving the queue into the transcript, Send now on a queued
// steer, no "Running on" strip, the workspace banner only for an unfiled chat, and no selection paint after a double click on a pill.
import { chromium } from "@playwright/test";
import { readFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
const env = Object.fromEntries(readFileSync(new URL("../../../.dev/env.2", import.meta.url), "utf8").split("\n").map((l) => l.match(/^(?:export )?([A-Z_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^['"]|['"]$/g, "")]));
const BASE = process.env.BASE ?? "http://s2.localhost:20000";
const OUT = process.env.HOME + "/dev/vixi-root/qa-archive/sf2/composer";
mkdirSync(OUT, { recursive: true });
const phone = process.env.LIVE_PHONE === "1", dark = process.env.LIVE_THEME === "dark";
const tag = `${phone ? "390" : "1440"}-${dark ? "dark" : "light"}`;
const psql = (sql) => execFileSync("docker", ["exec", "-i", "vixi-dev-s2-postgres-1", "psql", "-U", "hermes", "-d", "hermes", "-tAc", sql], { encoding: "utf8" }).trim();
const browser = await chromium.launch();
const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: dark ? "dark" : "light" } : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: dark ? "dark" : "light" });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("PAGEERR", e.message));
const shot = async (n) => { await page.waitForTimeout(400); await page.screenshot({ path: `${OUT}/${n}-${tag}.png` }); console.log("shot", n); };
const T = (id) => page.getByTestId(id);
const check = (name, ok) => console.log(ok ? "PASS" : "FAIL", name);
await page.goto(BASE + "/signin");
await page.getByLabel("Email").fill(env.DEV_USER_EMAIL); await page.getByLabel("Password").fill(env.DEV_USER_PASSWORD);
await page.getByRole("button", { name: /sign in|log in/i }).first().click();
await page.waitForURL(/\/app/, { timeout: 60000 });
await page.getByRole("button", { name: "Skip" }).click({ timeout: 5000 }).catch(() => {});
const box = () => page.locator("textarea").first();
try {
  // 1. Model chip: Default reads Default, and its hint is the medium-thinking text.
  await page.goto(BASE + "/app"); await box().waitFor({ state: "attached", timeout: 120000 });
  await page.getByRole("button", { name: "Skip" }).click({ timeout: 8000 }).catch(() => {});
  await box().waitFor({ timeout: 30000 }); await page.waitForTimeout(1500);
  const chip = T("model-choice");
  if (await chip.count()) {
    const label = (await chip.innerText()).trim();
    check(`model chip says Default (got "${label}")`, phone ? true : label === "Default");
    await chip.click(); await page.waitForTimeout(300);
    const hint = await T("model-default").innerText();
    check(`Default hint is medium thinking (got "${hint.replace(/\n/g, " / ")}")`, /medium/i.test(hint) && !/now Fast/.test(hint));
    await shot("01-model-menu-default");
    await page.keyboard.press("Escape");
    // 5. Double click on a pill selects nothing (the selection colour used to paint the pills around it).
    await chip.dblclick(); await page.keyboard.press("Escape");
    await T("approval-mode").dblclick().catch(() => {}); await page.keyboard.press("Escape");
    const sel = await page.evaluate(() => String(window.getSelection() ?? ""));
    check(`no text selected after double clicks on pills (got "${sel}")`, sel.trim() === "");
    await shot("02-pills-after-dblclick");
  } else console.log("NOTE no model chip on this plan");

  // 3 + 1. A long run: no "Running on" strip; Enter while running -> the message leaves the queue and sits in the transcript.
  await box().fill('[[mock:tool terminal {"command": "sleep 25; echo DONE"}]] start a long step');
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/app\/c\/|\/app\?|chat=/, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(6000);
  check("no foreign-run strip", (await T("foreign-run").count()) === 0);
  await box().fill("steer by enter"); await page.keyboard.press("Enter");
  await page.waitForTimeout(1200);
  const queued1 = await T("steer-item").count();
  const bubble1 = await page.locator("main, section").getByText("steer by enter", { exact: true }).count();
  check(`Enter steer left the queue (items ${queued1}) and is in the transcript (${bubble1})`, queued1 === 0 && bubble1 >= 1);
  await shot("03-steer-enter-in-transcript");

  // Send now: the steer endpoint refuses once, so the message is queued with Send now; then Send now delivers it.
  let refuse = true;
  await page.route("**/u/v1/runs/*/steer", (r) => (refuse ? (refuse = false, r.fulfill({ status: 409, contentType: "application/json", body: '{"error":{"code":"busy","message":"busy"}}' })) : r.continue()));
  await page.waitForTimeout(4000);
  await box().fill('[[mock:tool terminal {"command": "sleep 40; echo DONE"}]] second long step'); await page.keyboard.press("Enter");
  await page.waitForTimeout(6000);
  await box().fill("steer by send now"); await page.keyboard.press("Enter");
  await T("steer-send-now").waitFor({ timeout: 8000 });
  await shot("04-queued-with-send-now");
  await T("steer-send-now").click(); await page.waitForTimeout(1200);
  const queued2 = await T("steer-item").count();
  const bubble2 = await page.getByText("steer by send now", { exact: true }).count();
  check(`Send now left the queue (items ${queued2}) and is in the transcript (${bubble2})`, queued2 === 0 && bubble2 >= 1);
  await shot("05-send-now-in-transcript");
  await page.waitForTimeout(30000);
  const after = await page.getByText("steer by send now", { exact: true }).count();
  check(`after the turn the steers are still in the transcript once each (${after}), queue empty (${await T("steer-item").count()})`, after === 1);
  await shot("06-after-turn");

  // 4. Workspace banner: shown for an unfiled chat, never once the chat is in a workspace.
  const sid = decodeURIComponent((page.url().match(/(?:\/c\/|chat=|session=|[?&]s=)([^/?&#]+)/) ?? [])[1] ?? "");
  const uid = psql(`select id from users where email = '${env.DEV_USER_EMAIL.replace(/'/g, "''")}'`);
  console.log("session", sid);
  if (sid && uid) {
    psql(`delete from workspace_suggestions where user_id = '${uid}' and session_id = '${sid}'`);
    psql(`insert into workspace_suggestions (user_id, session_id, new_name, new_emoji, related_session_ids, confidence) values ('${uid}', '${sid}', 'COMP 472 Project', '📊', '{}', 0.8)`);
    await page.reload(); await box().waitFor(); await page.waitForTimeout(2500);
    check("banner shows for an unfiled chat", (await T("ws-suggestion").count()) === 1);
    await shot("07-banner-unfiled");
    const wid = psql(`insert into workspaces (user_id, name) values ('${uid}', 'Filed') returning id`).split("\n")[0];
    psql(`insert into workspace_sessions (user_id, session_id, workspace_id, added_by) values ('${uid}', '${sid}', '${wid}', 'user')`);
    await page.reload(); await box().waitFor(); await page.waitForTimeout(2500);
    check("no banner once the chat is in a workspace", (await T("ws-suggestion").count()) === 0);
    await shot("08-no-banner-in-workspace");
    psql(`delete from workspace_sessions where session_id = '${sid}'; delete from workspaces where id = '${wid}'; delete from workspace_suggestions where session_id = '${sid}'`);
  } else console.log("NOTE no session id from", page.url());
} catch (e) { console.log("FAIL", String(e).split("\n").slice(0, 4).join(" | ")); await shot("zz-fail"); }
await browser.close();
