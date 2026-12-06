import { chromium, webkit } from "@playwright/test";
import { startUnslopHarness } from "/Users/aradhajari/dev/vixi-root/worktrees/sf-unslop/apps/website/ui-check/unslop-vite.mjs";
import { mkdirSync } from "node:fs";
const out = process.env.HOME + "/dev/vixi-root/qa-archive/software-factory/round13/followup"; mkdirSync(out, { recursive: true });
const srv = await startUnslopHarness({ port: 5295 });
let bad = 0;
for (const [en, T] of [["chromium", chromium], ["webkit", webkit]]) {
  const b = await T.launch();
  for (const theme of ["light", "dark"]) for (const sw of [280, 240]) for (const lang of ["en", "de", "ru", "fr", "ja"]) {
    const p = await b.newPage({ viewport: { width: 400, height: 120 } });
    await p.goto(`${srv.url}/unslop.html?fx=seg&sw=${sw}&lang=${lang}&theme=${theme}`);
    await p.getByTestId("seg-host").waitFor(); await p.waitForTimeout(300);
    const r = await p.locator(".seg-opt").evaluateAll((els) => els.map((e) => ({ t: e.textContent, clipped: e.scrollWidth > e.clientWidth + 1 })));
    const clipped = r.filter((x) => x.clipped);
    if (clipped.length) { bad++; console.log("CLIPPED", en, theme, sw, lang, JSON.stringify(clipped)); }
    if (lang === "en" || clipped.length) await p.screenshot({ path: `${out}/seg-${en}-${theme}-${sw}-${lang}.png` });
    await p.close();
  }
  await b.close();
}
await srv.close(); console.log(bad ? `${bad} clipped` : "no clipping");
