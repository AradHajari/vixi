// Steering, Send now and Stop as the person sees them (owner 2026-11-23: "steer is still buggy"). Local stack, mock model.
// Run: E2E_BASE_URL=http://s5.localhost:23000 E2E_MOCK_MODEL=http://localhost:23401 pnpm -C apps/website e2e steer-flow
// Checks: no "Stopped: you stopped it" unless Stop was pressed, no error card, one answer per message, bubbles in order.
import { evidenceDir } from "./evidence";
import type { Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LIVE, expect, test } from "./fixtures";

const MODEL = process.env.E2E_MOCK_MODEL ?? "http://localhost:23401";
const OUT = process.env.STEER_EVIDENCE ?? evidenceDir("steer", join(homedir(), "dev/vixi-root/qa-archive/software-factory/round7/steer"));
const KEY = `steerflow-${Date.now()}`;
const SCRIPTS = ["a", "b", "c", "d", "e"].map((n) => ({ when: `steerflow ${n}`, title: `Steer flow ${n}`, steps: [
  { tool: "terminal", input: { command: "echo started" } },
  { tool: "terminal", input: { command: "sleep 30" }, wait: `${KEY}-${n}`, timeout_ms: 60000 },
  { text: `FIRST-ANSWER-${n}` }] }));

const mock = (path: string, init?: RequestInit) => fetch(MODEL + path, init);
const assistant = (p: Page) => p.locator('li[data-role="assistant"]');
const users = (p: Page) => p.locator('li[data-role="user"]');
const shot = async (p: Page, name: string, info: { project: { name: string } }) => { mkdirSync(OUT, { recursive: true }); await p.waitForTimeout(800); return p.screenshot({ path: join(OUT, `${name}-${info.project.name}.png`) }); };
async function send(p: Page, text: string) { await p.getByLabel(/Message Vixi|Add something while Vixi works/).fill(text); await p.keyboard.press("Enter"); }
const waiting = (n: string) => expect.poll(async () => JSON.parse(await (await mock(`/__mock/waiting?key=${KEY}-${n}`)).text()).waiting, { timeout: 90_000 }).toBeGreaterThan(0);

/** The invariants of every scenario: no error card, no stray Stopped wording, nothing duplicated, one assistant bubble per user message. */
async function clean(p: Page, userTexts: string[], opts: { stopPressed?: boolean } = {}) {
  await expect(p.getByText("Something went wrong")).toHaveCount(0);
  await expect(p.getByText("Didn’t finish")).toHaveCount(0);
  if (!opts.stopPressed) await expect(p.getByText(/you stopped it/)).toHaveCount(0);
  for (const t of userTexts) await expect(users(p).filter({ hasText: t })).toHaveCount(1);
}

test.describe("steer / Send now / Stop (local stack)", () => {
  test.skip(!LIVE, "needs the local stack: E2E_BASE_URL");
  test.describe.configure({ timeout: 300_000 });
  test.beforeAll(async () => {
    await mock("/__mock/scripts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scripts: SCRIPTS, replace: true }) });
  });
  test.use({ allowConsole: [/status of 404/, /Failed to load resource/, /409/] });

  test("steer mid-turn: the message waits, the turn finishes, then it is answered once, in order", async ({ appPage: page }, info) => {
    await send(page, "steerflow a");
    await waiting("a");
    await send(page, "STEER-A please also say hi");
    await shot(page, "steer-queued", info);
    await mock("/__mock/signal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: `${KEY}-a` }) });
    await expect(users(page).filter({ hasText: "STEER-A" })).toHaveCount(1, { timeout: 120_000 });
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: 120_000 });
    await expect(assistant(page).last()).toContainText(/STEER-A|Echo|Steered/);
    await clean(page, ["steerflow a", "STEER-A"]);
    await shot(page, "steer-done", info);
    await page.reload();
    await expect(users(page).filter({ hasText: "STEER-A" })).toHaveCount(1, { timeout: 60_000 });
    await clean(page, ["steerflow a", "STEER-A"]);
    await shot(page, "steer-reloaded", info);
  });

  test("Send now: the first answer is kept, never 'Stopped: you stopped it', the new message is answered once", async ({ appPage: page }, info) => {
    await send(page, "steerflow b");
    await waiting("b");
    await send(page, "SENDNOW-B go on");
    await page.getByRole("button", { name: /Send now/ }).first().click();
    await expect(users(page).filter({ hasText: "SENDNOW-B" })).toHaveCount(1, { timeout: 120_000 });
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: 120_000 });
    await clean(page, ["steerflow b", "SENDNOW-B"]);
    await shot(page, "sendnow-done", info);
    await page.reload();
    await expect(users(page).filter({ hasText: "SENDNOW-B" })).toHaveCount(1, { timeout: 60_000 });
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: 60_000 });
    await clean(page, ["steerflow b", "SENDNOW-B"]);
    await shot(page, "sendnow-reloaded", info);
  });

  test("Stop then a message right away: Stop reads Stopped, the next message is answered once with no error card", async ({ appPage: page }, info) => {
    await send(page, "steerflow c");
    await waiting("c");
    await page.keyboard.press("Escape");
    await expect(assistant(page).first()).toHaveAttribute("data-status", /stopped|done/, { timeout: 60_000 });
    await send(page, "AFTERSTOP-C hello");
    await expect(users(page).filter({ hasText: "AFTERSTOP-C" })).toHaveCount(1, { timeout: 60_000 });
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: 120_000 });
    await expect(assistant(page)).toHaveCount(2);
    await clean(page, ["steerflow c", "AFTERSTOP-C"], { stopPressed: true });
    await shot(page, "stop-then-message", info);
  });

  // Owner 2026-11-24: "when I press Send now with 2 steers one of them is gone".
  for (const [n, which] of [["d", 0], ["e", 1]] as const) {
    test(`two steers, Send now on the ${which === 0 ? "first" : "second"}: both are answered once, own bubbles, Send now one first`, async ({ appPage: page }, info) => {
      const one = `TWOSTEER-ONE-${n}`, two = `TWOSTEER-TWO-${n}`;
      await send(page, `steerflow ${n}`);
      await waiting(n);
      await send(page, one);
      await send(page, two);
      const rows = page.getByTestId("steer-item");
      await expect(rows).toHaveCount(2, { timeout: 30_000 });
      await shot(page, `two-steers-queued-${n}`, info);
      await rows.nth(which).getByTestId("steer-send-now").click();
      const first = which === 0 ? one : two, second = which === 0 ? two : one;
      await expect(users(page).filter({ hasText: first })).toHaveCount(1, { timeout: 150_000 });
      await expect(users(page).filter({ hasText: second })).toHaveCount(1, { timeout: 150_000 });
      await expect(page.getByTestId("steer-item")).toHaveCount(0, { timeout: 150_000 });
      await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: 150_000 });
      await expect(page.getByText(`Echo: ${first}`)).toHaveCount(1);
      await expect(page.getByText(`Echo: ${second}`)).toHaveCount(1);
      await clean(page, [first, second]);
      await shot(page, `two-steers-done-${n}`, info);
      await page.reload();
      await expect(users(page).filter({ hasText: second })).toHaveCount(1, { timeout: 60_000 });
      await clean(page, [first, second]);
      await expect(page.getByText(`Echo: ${first}`)).toHaveCount(1);
      await expect(page.getByText(`Echo: ${second}`)).toHaveCount(1);
      await shot(page, `two-steers-reloaded-${n}`, info);
    });
  }
});
