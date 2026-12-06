// Round 13 check: chromium + webkit × desktop + phone × light + dark over the unslop fixtures. Asserts the folding rules and that no fact
// shows twice, writes screenshots. Usage: node apps/website/ui-check/unslop.mjs [outDir]
import { chromium, webkit } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { startUnslopHarness } from "./unslop-vite.mjs";

const out = path.resolve(process.argv[2] ?? "qa-archive/software-factory/round13/after");
mkdirSync(out, { recursive: true });
const srv = await startUnslopHarness();
const fails = [];
const check = (ok, msg) => { if (!ok) { fails.push(msg); console.log("FAIL", msg); } };
const SIZES = { desktop: [1100, 800], phone: [390, 844] };
const vis = (page, sel) => page.locator(sel).evaluateAll((els) => els.filter((e) => e.getClientRects().length && !e.closest("[inert]")).length);

for (const [eng, type] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await type.launch();
  for (const [sz, [w, h]] of Object.entries(SIZES)) for (const theme of ["light", "dark"]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: sz === "phone" });
    const page = await ctx.newPage();
    const tag = `${eng}-${sz}-${theme}`;
    const open = async (fx) => { await page.goto(`${srv.url}/unslop.html?fx=${fx}&theme=${theme}`); await page.getByTestId("page").waitFor(); await page.waitForTimeout(500); };
    for (const [fx, lines, cards] of [["c1", 1, 0], ["c2", 2, 0]]) {
      await open(fx);
      check(await vis(page, '[data-testid="command-line"]') === lines, `${tag} ${fx}: ${lines} command lines`);
      check(await vis(page, '[data-testid="terminal-card"]') === cards, `${tag} ${fx}: no cards`);
      await page.screenshot({ path: `${out}/${fx}-${tag}.png` });
    }
    for (const fx of ["c5", "c20"]) {
      await open(fx);
      check(await vis(page, '[data-testid="steps-line"]') === 1, `${tag} ${fx}: one summary line`);
      check(await vis(page, '[data-testid="terminal-card"]') === 0 && await vis(page, '[data-testid="command-line"]') === 0, `${tag} ${fx}: nothing else visible`);
      await page.screenshot({ path: `${out}/${fx}-${tag}.png` });
      await page.getByTestId("steps-line").click(); await page.waitForTimeout(600);
      check(await vis(page, '[data-testid="command-line"]') === (fx === "c5" ? 5 : 20), `${tag} ${fx}: opened = one line per command`);
      check(await vis(page, '[data-testid="terminal-card"]') === 0, `${tag} ${fx}: still no card when the summary is open`);
      if (fx === "c5") {
        await page.getByTestId("command-line").nth(3).locator("button").first().click(); await page.waitForTimeout(600);
        check(await vis(page, '[data-testid="terminal-card"]') === 1, `${tag} c5: a line opens to its card`);
        const txt = await page.getByTestId("terminal-card").first().innerText();
        check(txt.includes("import pytest"), `${tag} c5: heredoc body only in the opened card`);
        await page.screenshot({ path: `${out}/c5-open-${tag}.png` });
      }
    }
    await open("live");
    check(await vis(page, '[data-testid="terminal-card"]') === 1 && await vis(page, '[data-testid="steps-line"]') === 1, `${tag} live: finished ones fold into one line, the running command is the only card`);
    check(!/Running a command/.test(await page.getByTestId("page").innerText()), `${tag} live: the running command is not said twice`);
    await page.screenshot({ path: `${out}/live-${tag}.png` });
    await open("pending");
    check(await vis(page, '[data-testid="approval-card"]') === 1, `${tag} pending: one approval card`);
    const body = await page.getByTestId("page").innerText();
    check((body.match(/git commit -am/g) ?? []).length === 1, `${tag} pending: the command appears once`);
    check(!/Run a command/.test(body), `${tag} pending: no repeated 'Run a command'`);
    check(await vis(page, '[data-testid="terminal-card"]') === 0, `${tag} pending: the command is the approval card's, not a second card`);
    await page.screenshot({ path: `${out}/pending-${tag}.png` });
    for (const fx of ["allowed", "denied"]) {
      await open(fx);
      check(await vis(page, '[data-testid="approval-card"]') === 0, `${tag} ${fx}: no approval card (it folded into the command's line)`);
      check(await vis(page, `[data-testid="command-line"][data-outcome="${fx === "denied" ? "denied" : "done"}"]`) === 1, `${tag} ${fx}: the command's own line says how it ended`);
      check(await vis(page, '[data-testid="terminal-card"]') === 0, `${tag} ${fx}: no terminal card`);
      await page.screenshot({ path: `${out}/${fx}-${tag}.png` });
    }
    await open("research");
    await page.screenshot({ path: `${out}/research-${tag}.png` });
    await ctx.close();
  }
  await browser.close();
}
await srv.close();
console.log(fails.length ? `${fails.length} FAILED` : "ALL OK");
process.exit(fails.length ? 1 : 0);
