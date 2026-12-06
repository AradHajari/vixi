// sf2-stream check: desktop 1440 + phone 390 × light + dark over the sf2 fixtures (chromium; webkit for the spinner check).
// Asserts the transcript rules and writes screenshots. Usage: node apps/website/ui-check/sf2-stream.mjs [outDir]
import { chromium, webkit } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { startSf2Harness } from "./sf2-stream-vite.mjs";

const out = path.resolve(process.argv[2] ?? "qa-archive/sf2/stream");
mkdirSync(out, { recursive: true });
const srv = await startSf2Harness();
const fails = [];
const check = (ok, msg) => { if (!ok) { fails.push(msg); console.log("FAIL", msg); } else console.log("ok  ", msg); };
const SIZES = { desktop: [1440, 900], phone: [390, 844] };
const vis = (page, sel) => page.locator(sel).evaluateAll((els) => els.filter((e) => e.getClientRects().length && !e.closest("[inert]") && getComputedStyle(e).visibility !== "hidden").length);

for (const [eng, type] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await type.launch();
  for (const [sz, [w, h]] of Object.entries(SIZES)) for (const theme of ["light", "dark"]) {
    if (eng === "webkit" && (sz !== "desktop" || theme !== "light")) continue;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: sz === "phone", deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const tag = `${eng}-${sz}-${theme}`;
    const open = async (fx) => { await page.goto(`${srv.url}/sf2.html?fx=${fx}&theme=${theme}`); await page.getByTestId("page").waitFor(); await page.waitForTimeout(1500); };
    const shot = (name) => page.screenshot({ path: `${out}/${name}-${tag}.png`, fullPage: true });

    await open("narrated");
    check(await vis(page, '[data-testid="tool-group"]') === 2, `${tag} narrated: two tool groups, narration between`);
    const order = await page.locator('[data-testid="assistant-text"] > *').evaluateAll((els) => els.map((e) => (e.matches('[data-testid="tool-group"]') ? "G" : "T")).join(""));
    check(order === "TGTGT", `${tag} narrated: order text/group/text/group/text (${order})`);
    check((await page.getByTestId("steps-line").first().innerText()).includes("Ran 4 commands"), `${tag} narrated: first group line counts its commands`);
    check(await vis(page, '[data-testid="group-failed"]') === 1, `${tag} narrated: the failure is on its line`);
    check(await vis(page, '[data-testid="terminal-card"]') === 0, `${tag} narrated: finished commands are folded`);
    await shot("01-narrated");
    await page.getByTestId("steps-line").first().click(); await page.waitForTimeout(700);
    check(await vis(page, '[data-testid="command-line"]') === 4, `${tag} narrated: the group opens to one row per command`);
    await shot("02-narrated-open");

    await open("live");
    check(await vis(page, '[data-testid="turn-status"]') === 1, `${tag} live: one thinking row`);
    check(await page.locator(".ct-line-vixi, [class*=mascot]").count() === 0, `${tag} live: no mascot`);
    check((await page.getByTestId("thinking-peek").innerText()).includes("Mapping the RBAC"), `${tag} live: the peek names the latest thought`);
    const spin = await page.locator('[data-testid="turn-status"] .ct-mark-spin').evaluate((e) => { const a = e.getAnimations()[0]; return a ? { name: a.animationName, running: a.playState, dur: a.effect.getTiming().duration } : null; });
    check(spin?.running === "running", `${tag} live: spinner is a running CSS animation (${JSON.stringify(spin)})`);
    await shot("03-live-thinking");
    await page.getByTestId("turn-status").click(); await page.waitForTimeout(700);
    await shot("04-live-thinking-open");

    await open("livecmd");
    check(await vis(page, '[data-testid="terminal-card"]') === 1, `${tag} livecmd: the running command is a card`);
    check(await vis(page, '[data-testid="turn-status"]') === 0, `${tag} livecmd: no second live row while a command runs`);
    await shot("05-live-command");

    await open("md");
    await shot("06-markdown");

    await open("compact");
    check(await vis(page, '[data-testid="compaction"][data-status="done"]') === 1, `${tag} compact: the earlier compaction is a done block`);
    check(await page.locator('[data-role="user"]').evaluateAll((els) => els.every((e) => !/CONTEXT|summary/i.test(e.textContent ?? ""))), `${tag} compact: no user bubble holds the summary`);
    await page.waitForTimeout(600);
    check(await vis(page, '[data-testid="compaction"][data-status="running"]') === 1, `${tag} compact: a running compaction is a running block`);
    await page.getByTestId("compaction-line").first().click(); await page.waitForTimeout(700);
    check(await vis(page, '[data-testid="context-summary"]') === 1, `${tag} compact: the block opens to the summary`);
    await shot("07-compaction");
    await ctx.close();
  }
  await browser.close();
}
await srv.close();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nall checks passed");
process.exit(fails.length ? 1 : 0);
