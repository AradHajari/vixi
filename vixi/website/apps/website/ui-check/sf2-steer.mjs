// sf2 steer check: the live view after a steer (turn split at the steer) and the reloaded transcript look the same.
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { startSf2Harness } from "./sf2-stream-vite.mjs";
const out = path.resolve(process.argv[2] ?? "qa-archive/sf2/stream");
mkdirSync(out, { recursive: true });
const srv = await startSf2Harness();
const browser = await chromium.launch();
let fail = 0;
for (const [sz, w, h] of [["desktop", 1440, 900], ["phone", 390, 844]]) {
  const page = await (await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2 })).newPage();
  const seq = {};
  for (const fx of ["steerlive", "steerreload"]) {
    await page.goto(`${srv.url}/sf2.html?fx=${fx}&theme=light`); await page.getByTestId("page").waitFor(); await page.waitForTimeout(1200);
    seq[fx] = await page.locator('[data-testid="page"] > li').evaluateAll((els) => els.map((e) => `${e.dataset.role}:${(e.textContent ?? "").replace(/\s+/g, " ").replace(/Worked for.*$/, "").trim().slice(0, 60)}`));
    await page.screenshot({ path: `${out}/08-${fx}-${sz}.png`, fullPage: true });
  }
  const same = JSON.stringify(seq.steerlive) === JSON.stringify(seq.steerreload);
  if (!same) fail++;
  console.log(same ? "ok  " : "FAIL", sz, JSON.stringify(seq, null, 1));
}
await browser.close(); await srv.close();
process.exit(fail ? 1 : 0);
