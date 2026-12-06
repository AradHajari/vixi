// The Run card is gone from the thread; the dock under the composer carries everything it showed (lane sf-dock).
// Asserts on the fixture harness (team-harness.tsx) for every scene, desktop + phone, light + dark, Chromium + WebKit,
// and writes screenshots. Usage: node apps/website/ui-check/team-dock.mjs   (TEAM_BASE=<url> reuses a running harness)
// Env: DOCK_OUT (screenshots), TEAM_BROWSERS=chromium,webkit.
import { chromium, webkit } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { startTeamHarness } from "./team-vite.mjs";

const OUT = process.env.DOCK_OUT ?? path.join(os.homedir(), "dev/vixi-root/qa-archive/software-factory/round11/dock");
mkdirSync(OUT, { recursive: true });
const ENGINES = { chromium, webkit };
const BROWSERS = (process.env.TEAM_BROWSERS ?? "chromium,webkit").split(",");
const SIZES = { desktop: [1360, 860, false], phone: [390, 844, true] };
const SCENES = ["running", "done", "failed", "needs-you", "coder", "stopped", "question", "long-names", "many", "helper-done", "coder-chat"];

let failures = 0;
const check = (ok, msg) => { if (!ok) { failures++; console.log("  FAIL", msg); } else console.log("  ok  ", msg); };

const server = process.env.TEAM_BASE ? { url: process.env.TEAM_BASE, close: async () => {} } : await startTeamHarness({ port: 5291 });
try {
  for (const b of BROWSERS) {
    const browser = await ENGINES[b].launch();
    for (const [size, [width, height, touch]] of Object.entries(SIZES)) {
      for (const theme of ["light", "dark"]) {
        const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: touch, isMobile: touch && b === "chromium", colorScheme: theme });
        for (const scene of SCENES) {
          const tag = `${b}-${size}-${theme}-${scene}`;
          console.log(tag);
          const page = await ctx.newPage();
          const errors = [];
          page.on("pageerror", (e) => errors.push(e.message));
          await page.goto(`${server.url}/team.html?scene=${scene}&theme=${theme}`);
          await page.waitForFunction(() => window.__team?.ready, null, { timeout: 60000 });
          await page.evaluate(() => { const s = document.querySelector('[data-testid="messages"]'); if (s) s.scrollTop = s.scrollHeight; });
          await page.waitForTimeout(700);
          check(await page.getByTestId("run-card").count() === 0, "no in-chat run card");
          // Phone: the summary row opens the tree in a sheet; desktop: the dock is already there.
          const phone = size === "phone";
          if (phone) {
            const sum = page.getByTestId("team-summary").getByRole("button").first();
            if (await sum.count()) { await sum.click(); await page.waitForTimeout(500); }
          }
          const tree = phone ? page.getByRole("dialog").getByRole("tree") : page.getByTestId("team-tree").getByRole("tree");
          if (!(await tree.count())) { console.log("  (no tree in this scene)"); await page.close(); continue; }
          const rows = tree.locator('[data-testid="team-row"]');
          const n = await rows.count();
          check(n >= 2, `tree: Vixi plus its helpers (${n} rows)`);
          check(await tree.locator('[role="treeitem"][aria-level="1"]').count() === 1, "one root row at level 1");
          check(await tree.locator('[role="treeitem"][aria-level="2"]').count() >= 1, "helpers hang under it at level 2+");
          check(await tree.locator('[role="treeitem"][aria-current="page"][aria-selected="true"]').count() === 1, "the chat on screen is the one selected row");
          check(await page.getByTestId("tray-header").count() === 0 && await page.getByTestId("run-stop-all").count() === 0, "no header, no Stop all");
          check(await page.getByTestId("member-details").count() === 0 && await page.getByTestId("member-detail").count() === 0 && await page.locator(".tm-detail-btn, .tm-chev .ct-chev").count() === 0, "no details panel and no chevrons under the input");
          check(await tree.locator(".tm-mark").count() >= 1 && await tree.locator(".badge-success, .badge-accent").count() === 0, "mark + words, no status pill");
          check(await tree.locator(".tm-dev, .sw-chip").count() === 0, "no device chip on a row");
          const rootRow = tree.locator('[data-testid="team-row"][data-root]');
          check(/^(Vixi)/.test((await rootRow.innerText()).trim()) && !/\bReady\b/.test(await rootRow.innerText()), "root row reads 'Vixi · <state>', never 'Ready'");
          const wrapW = await rows.first().evaluate((r) => ({ sw: r.scrollWidth, cw: r.clientWidth }));
          check(wrapW.sw <= wrapW.cw + 1, "row does not overflow");
          const helperRow = rows.nth(1);
          const status = await helperRow.getAttribute("data-s");
          if (["running", "queued"].includes(status ?? "")) check(await helperRow.getByTestId("member-stop").count() === 1, `running helper has a Stop square (${status})`);
          check(await tree.locator('[data-testid="team-row"][data-root] [data-testid="member-stop"]').count() === 0, "no stop on the root row");
          check(await page.getByTestId("dock-note").count() === 0, "no standing notice line");
          await page.waitForTimeout(400);
          await page.screenshot({ path: path.join(OUT, `${tag}.png`) });
          // Asks stay answerable: the question / approval cards are in the chat or pinned.
          if (["needs-you", "question"].includes(scene)) {
            const asks = await page.locator('[data-testid="approval-card"], [data-testid="question-card"], [data-testid="pinned-asks"], [data-testid="helper-approval"]').count();
            check(asks > 0 || (await page.getByRole("button", { name: /allow|approve|once|answer|send/i }).count()) > 0, "helper's ask still answerable");
          }
          // Transcript: row click opens the member chat.
          if (size === "desktop" && theme === "light" && scene === "done") {
            await helperRow.locator(".tm-text").first().click();
            await page.waitForTimeout(900);
            check(await page.locator('[data-testid="member-layer"], [data-member-chat], [aria-label*="chat" i]').count() > 0, "row click opens the helper's chat");
            check(await page.getByTestId("member-send-to-main").count() === 0, "no 'Send to Vixi instead' button");
            await page.screenshot({ path: path.join(OUT, `${tag}-helper-selected.png`) });
            await page.getByTestId("team-tree").locator('[data-testid="team-row"][data-root]').click();
            await page.waitForTimeout(900);
            check(await page.locator('[data-testid="member-layer"]').count() === 0 || !(await page.locator('[data-testid="member-layer"]').first().isVisible()), "the Vixi row goes back to the main chat");
            await page.screenshot({ path: path.join(OUT, `${tag}-root-selected.png`) });
          }
          check(errors.length === 0, `no page errors ${errors[0] ?? ""}`);
          await page.close();
        }
        await ctx.close();
      }
    }
    await browser.close();
  }
} finally { await server.close(); }
console.log(failures ? `${failures} FAILED` : "ALL OK");
process.exit(failures ? 1 : 0);
