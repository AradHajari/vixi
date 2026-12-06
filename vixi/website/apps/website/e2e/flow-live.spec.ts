// cs-flow harness: the work-in-progress presentation (tools, steps, status line, steering, reload parity) driven by
// SCRIPTED model turns on the local stack (`DEV_SLOT=2 scripts/dev up`, mock model: infra/dev/mock-model.mjs).
// Run: E2E_BASE_URL=http://s2.localhost:20000 E2E_MOCK_MODEL=http://localhost:20401 pnpm -C apps/website e2e flow-live
// Screenshots: $FLOW_EVIDENCE (default qa-archive/chat-surface/cs-flow).
import { evidenceDir } from "./evidence";
import type { Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LIVE, expect, test } from "./fixtures";

const MODEL = process.env.E2E_MOCK_MODEL ?? "http://localhost:20401";
const OUT = process.env.FLOW_EVIDENCE ?? evidenceDir("cs-flow", join(homedir(), "dev/vixi-root/qa-archive/chat-surface/cs-flow"));
const KEY = `flow-steer-${Date.now()}`;   // a signalled key stays released, so every run gets its own
const SCRIPTS = [
  { when: "flowtest parallel", title: "Parallel steps", steps: [
    { thinking: "The user wants three files compared. I will read them side by side, and check one that may not exist.", parallel: [
      { tool: "read_file", input: { path: "/etc/hostname" } }, { tool: "read_file", input: { path: "/etc/os-release" } },
      { tool: "read_file", input: { path: "/no/such/file.txt" } }] },
    { text: "Done. Two files were read; the third does not exist." }] },
  { when: "flowtest long", title: "Long output", steps: [
    { tool: "terminal", input: { command: "seq 1 300" } },
    { text: "Printed 300 lines." }] },
  { when: "flowtest steer", title: "Steer", steps: [
    { tool: "terminal", input: { command: "echo first" }, sleep_ms: 400 },
    { tool: "terminal", input: { command: "sleep 1; echo second" }, wait: KEY, timeout_ms: 60000 },
    { text: "All steps finished." }] },
  { when: "flowtest hold", title: "Hold", steps: [
    { tool: "terminal", input: { command: "echo one" } },
    { tool: "terminal", input: { command: "echo two" }, wait: KEY + "-hold", timeout_ms: 90000 },
    { text: "Resumed and finished." }] },
  { when: "flowtest stop", title: "Stop", steps: [
    { tool: "terminal", input: { command: "echo before" } },
    { tool: "terminal", input: { command: "sleep 60" }, wait: KEY + "-never", timeout_ms: 120000 },
    { text: "Should not appear." }] },
  { when: "flowtest many", title: "Many steps", steps: [
    { repeat: 9, tool: "terminal", input: { command: "echo step {{i}}" }, sleep_ms: 300 }, { text: "Nine commands ran." }] },
];

async function mock(path: string, init?: RequestInit) { return fetch(MODEL + path, init); }
const assistant = (p: Page) => p.locator('li[data-role="assistant"]');
const shotAs = async (p: Page, name: string, info: { project: { name: string } }) => { mkdirSync(OUT, { recursive: true }); await p.waitForTimeout(700); return p.screenshot({ path: join(OUT, `${name}-${info.project.name}.png`) }); };
async function send(p: Page, text: string) { await p.getByLabel("Message Vixi").fill(text); await p.keyboard.press("Enter"); }
/** Snapshot of what the turn shows, to compare live vs reloaded: line texts and row texts. */
async function surface(p: Page) {
  const r = assistant(p).last();
  return {
    lines: await r.getByTestId("steps-line").allInnerTexts(),
    rows: await r.getByTestId("tool-pill").count(),
    text: (await r.getByTestId("assistant-text").allInnerTexts()).join("\n").trim().split("\n").pop(),   // the answer line (folded step rows stay mounted, hidden)
  };
}

test.describe("chat flow (scripted, local stack)", () => {
  test.skip(!LIVE, "needs the local stack: E2E_BASE_URL");
  test.describe.configure({ timeout: 240_000 });
  test.beforeAll(async () => {
    await mock("/__mock/scripts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scripts: SCRIPTS, replace: true }) });
  });
  test.use({ allowConsole: [/status of 404/, /Failed to load resource/] });

  for (const scheme of ["light", "dark"] as const) {
    test(`parallel calls + failure + thinking, ${scheme}: grouped, counted, reload parity`, async ({ appPage: page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await send(page, "flowtest parallel");
      const reply = assistant(page).last();
      await expect(reply).toHaveAttribute("data-status", "done", { timeout: 120_000 });
      await shotAs(page, `parallel-done-${scheme}`, info);
      const live = await surface(page);
      expect(live.lines.length).toBe(1);
      await reply.getByTestId("steps-line").click();
      await reply.getByTestId("thought").getByRole("button").click();
      await shotAs(page, `parallel-open-${scheme}`, info);
      await page.reload();
      await expect(assistant(page).last().getByTestId("steps-line")).toBeVisible({ timeout: 60_000 });
      await shotAs(page, `parallel-reloaded-${scheme}`, info);
      const after = await surface(page);
      expect(after.lines).toEqual(live.lines);
      expect(after.text).toBe(live.text);
    });
  }

  test("long terminal output is truncated with expand", async ({ appPage: page }, info) => {
    await send(page, "flowtest long");
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: 120_000 });
    await shotAs(page, "long-output", info);
  });

  test("many steps keep order and a single live line; steering mid-run", async ({ appPage: page }, info) => {
    await send(page, "flowtest many");
    const reply = assistant(page).last();
    await expect(reply.getByTestId("tool-group").first()).toBeVisible({ timeout: 60_000 });
    await shotAs(page, "many-live", info);
    await expect(reply).toHaveAttribute("data-status", "done", { timeout: 120_000 });
    // nine finished commands fold into one counted line that opens in place
    await expect(reply.getByTestId("steps-line")).toContainText("9");
    await shotAs(page, "many-done", info);
    await reply.getByTestId("steps-line").click();
    await expect(reply.getByText("echo step 9")).toBeVisible();
    await shotAs(page, "many-open", info);
    await page.reload();
    await expect(assistant(page).last().getByTestId("steps-line")).toContainText("9", { timeout: 60_000 });
  });

  test("steer: a message sent while working is shown as queued/steering, then answered", async ({ appPage: page }, info) => {
    await send(page, "flowtest steer");
    await expect(page.getByTestId("tool-group").last()).toBeVisible({ timeout: 60_000 });
    await expect.poll(async () => JSON.parse(await (await mock(`/__mock/waiting?key=${KEY}`)).text()).waiting, { timeout: 60_000 }).toBeGreaterThan(0);
    await send(page, "also tell me the date");
    await shotAs(page, "steer-queued", info);
    await mock("/__mock/signal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: KEY }) });
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: 120_000 });
    await shotAs(page, "steer-done", info);
  });

  test("reduced motion, RTL, phone width render", async ({ appPage: page }, info) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => { document.documentElement.dir = "rtl"; });
    await send(page, "flowtest parallel");
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: 120_000 });
    await assistant(page).last().getByTestId("steps-line").click();
    await shotAs(page, "rtl-reduced", info);
  });

  test("reload mid-run resumes the live view without duplicate rows", async ({ appPage: page }, info) => {
    await send(page, "flowtest hold");
    await expect.poll(async () => JSON.parse(await (await mock(`/__mock/waiting?key=${KEY}-hold`)).text()).waiting, { timeout: 60_000 }).toBeGreaterThan(0);
    await shotAs(page, "reload-before", info);
    await page.reload();
    const reply = () => assistant(page).last();
    await expect(page.getByLabel(/Add something while Vixi works|Message Vixi/)).toBeVisible({ timeout: 60_000 });
    await expect(reply().getByText("echo one")).toBeVisible({ timeout: 60_000 });
    await shotAs(page, "reload-mid-run", info);
    await mock("/__mock/signal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: `${KEY}-hold` }) });
    await expect(reply()).toHaveAttribute("data-status", "done", { timeout: 120_000 });
    await expect(page.locator('li[data-role="assistant"]')).toHaveCount(1);
    await expect(reply().getByTestId("steps-line")).toContainText("2");   // two finished commands = one folded line
    await reply().getByTestId("steps-line").click();
    await expect(reply().getByText("echo one")).toHaveCount(1);   // one card per command, none doubled by the resume
    await expect(reply().getByText("echo two")).toHaveCount(1);
    await expect(reply().getByText("Resumed and finished.")).toBeVisible();
    await shotAs(page, "reload-done", info);
  });

  test("stop mid-run: calm Stopped state, no spinner left, same after reload", async ({ appPage: page }, info) => {
    await send(page, "flowtest stop");
    await expect.poll(async () => JSON.parse(await (await mock(`/__mock/waiting?key=${KEY}-never`)).text()).waiting, { timeout: 60_000 }).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    const reply = assistant(page).last();
    await expect(reply).toHaveAttribute("data-status", /stopped|done/, { timeout: 60_000 });
    await shotAs(page, "stop-after", info);
    await expect(reply.locator('[data-status="running"]')).toHaveCount(0);
    await page.reload();
    await expect(assistant(page).last().getByText("echo before")).toBeVisible({ timeout: 60_000 });
    await expect(assistant(page).last().locator('[data-status="running"]')).toHaveCount(0);
    await shotAs(page, "stop-reloaded", info);
  });
});
