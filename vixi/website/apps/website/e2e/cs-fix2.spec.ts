// cs-fix2 harness (scripted mock model, local stack): inline diagram width, no device mark after reload, plain failed steps,
// curl/missing-tool commands folded into steps, no "Files changed" card for scratch files.
// Run: E2E_BASE_URL=http://s8.localhost:26000 E2E_MOCK_MODEL=http://localhost:26401 pnpm -C apps/website e2e cs-fix2
import { evidenceDir } from "./evidence";
import type { Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LIVE, expect, test } from "./fixtures";

const MODEL = process.env.E2E_MOCK_MODEL ?? "http://localhost:26401";
const OUT = process.env.FIX2_EVIDENCE ?? evidenceDir("cs-fix2", join(homedir(), "dev/vixi-root/qa-archive/chat-surface/cs-fix2"));
const DIAGRAM = "```mermaid\nflowchart LR\n  A[Sign up] --> B[Verify email]\n  B --> C[Create workspace]\n  C --> D[Invite the team]\n  D --> E[Connect tools]\n  E --> F[First automation]\n```\n\nThe flow has six stages, from sign-up to a first automation.";
const SCRIPTS = [
  { when: "fix2 diagram", title: "Diagram", steps: [{ text: DIAGRAM }] },
  { when: "fix2 browser", title: "Browser fail", steps: [
    { tool: "browser_exec", input: { code: "ensure_real_tab()\nnew_tab(\"https://example.com\")\nwait_for_load()\nprint(page_info())" } },
    { text: "I could not open the page in a browser, so I could not read it." }] },
  { when: "fix2missing", title: "Missing tool", steps: [
    { tool: "terminal", input: { command: "pdftoppm -png -r 80 paper.pdf page" } },
    { tool: "terminal", input: { command: "python3 -c \"import fitz\"" } },
    { text: "I could not turn the PDF into images here, so I read its text instead." }] },
  { when: "fix2 typo", title: "Typo URL", steps: [
    { tool: "terminal", input: { command: "curl -sS https://exmaple.invalid/" } },
    { tool: "terminal", input: { command: "curl -sS https://www.exmaple.invalid/" } },
    { tool: "terminal", input: { command: "curl -sS http://exmaple.invalid/" } },
    { text: "That address does not exist. Did you mean example.com?" }] },
  { when: "fix2 scratch", title: "Scratch", steps: [
    { tool: "write_file", input: { path: "/tmp/scratch_check.py", content: "print(1)\n" } },
    { tool: "terminal", input: { command: "python3 /tmp/scratch_check.py" } },
    { text: "It prints 1." }] },
];
async function mock(path: string, init?: RequestInit) { return fetch(MODEL + path, init); }
const assistant = (p: Page) => p.locator('li[data-role="assistant"]');
const shotAs = async (p: Page, name: string, info: { project: { name: string } }) => { mkdirSync(OUT, { recursive: true }); await p.waitForTimeout(900); return p.screenshot({ path: join(OUT, `${name}-${info.project.name}.png`) }); };
async function send(p: Page, text: string) { await p.getByLabel("Message Vixi").fill(text); await p.keyboard.press("Enter"); }

test.describe("cs-fix2 (scripted, local stack)", () => {
  test.skip(!LIVE, "needs the local stack: E2E_BASE_URL");
  test.describe.configure({ timeout: 240_000 });
  test.beforeAll(async () => { await mock("/__mock/scripts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scripts: SCRIPTS, replace: true }) }); });
  test.use({ allowConsole: [/status of 404/, /Failed to load resource/] });

  for (const scheme of ["light", "dark"] as const) {
    test(`diagram fills the card, no device mark after reload, ${scheme}`, async ({ appPage: page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await send(page, "fix2 diagram");
      await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: 120_000 });
      const card = page.getByTestId("mermaid").last();
      await expect(page.locator(".md-mermaid svg").last()).toBeVisible({ timeout: 60_000 });
      await shotAs(page, `diagram-live-${scheme}`, info);
      await page.reload();
      await expect(page.locator(".md-mermaid svg").last()).toBeVisible({ timeout: 60_000 });
      const svg = await page.locator(".md-mermaid svg").last().boundingBox();
      const box = await page.locator(".md-mermaid").last().boundingBox();
      console.log(`diagram ${info.project.name} ${scheme}: svg ${Math.round(svg!.width)}x${Math.round(svg!.height)} in ${Math.round(box!.width)}`);
      expect(svg!.width).toBeGreaterThan(Math.min(box!.width * 0.85, 400));
      await expect(page.getByText(/^From /)).toHaveCount(0);
      await shotAs(page, `diagram-reload-${scheme}`, info);
    });
  }

  for (const scheme of ["light", "dark"] as const) for (const [key, name] of [["fix2 browser", "browser"], ["fix2missing", "missing"], ["fix2 typo", "typo"]] as const) {
    test(`failed attempts stay short: ${name}, ${scheme}`, async ({ appPage: page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.keyboard.press("Meta+Shift+O").catch(() => {});
      await send(page, key);
      const reply = assistant(page).last();
      await expect(reply).toHaveAttribute("data-status", "done", { timeout: 120_000 });
      await expect(reply.getByTestId("steps-line")).toBeVisible();
      await shotAs(page, `${name}-folded-${scheme}`, info);
      await reply.getByTestId("steps-line").click();
      await shotAs(page, `${name}-open-${scheme}`, info);
      const txt = await reply.innerText();
      expect(txt).not.toMatch(/ensure_real_tab|new_tab\(|executable_path|pdftoppm|curl -sS/);
      await expect(reply.getByTestId("terminal-card")).toHaveCount(0);
      await page.reload();
      await expect(assistant(page).last().getByTestId("steps-line")).toBeVisible({ timeout: 60_000 });
      expect(await assistant(page).last().innerText()).not.toMatch(/ensure_real_tab|new_tab\(|executable_path|curl -sS/);
      await shotAs(page, `${name}-reload-${scheme}`, info);
    });
  }

  test("scratch files make no Files changed card", async ({ appPage: page }, info) => {
    await send(page, "fix2 scratch");
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: 120_000 });
    await page.waitForTimeout(2500);
    await shotAs(page, "scratch", info);
    await expect(page.getByText(/files? changed/i)).toHaveCount(0);
  });
});
