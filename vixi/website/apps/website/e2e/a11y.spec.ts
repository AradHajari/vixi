// WCAG 2.2 AA scan with axe-core: every English route in the sitemap, the auth pages, the 404, and the home page
// in three other locales (fr, ar = RTL, ja = CJK). Light and dark themes. Fails on serious or critical violations;
// minor/moderate ones are listed in the attachment and the log.
import AxeBuilder from "@axe-core/playwright";
import type { Page, TestInfo } from "@playwright/test";
import { expect, isMobile, test } from "./fixtures";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const BLOCKING = new Set(["serious", "critical"]);
const LOCALE_PREFIX = /^\/(fr|es|de|it|pt-BR|nl|sv|pl|tr|ru|uk|ja|ko|zh-CN|zh-TW|hi|id|vi|th|ar|fa|he)(\/|$)/;

async function englishRoutes(page: Page): Promise<string[]> {
  const res = await page.request.get("/sitemap.xml");
  expect(res.status()).toBe(200);
  const xml = await res.text();
  const paths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1].trim()).pathname.replace(/\/+$/, "") || "/");
  return [...new Set(paths)].filter((p) => !LOCALE_PREFIX.test(p));
}

type Theme = "light" | "dark";

async function scan(page: Page, path: string, theme: Theme, info: TestInfo, o: { settle?: boolean } = {}) {
  await page.addInitScript((th) => { try { localStorage.setItem("hermes:theme", th); } catch { /* blocked */ } }, theme);
  const res = await page.goto(path);
  expect([200, 404]).toContain(res?.status());
  await page.waitForLoadState("networkidle");
  await expect(page.locator("html"), `theme on ${path}`).toHaveAttribute("data-theme", theme);
  // Live motion: jump every finite animation in flight (a pill fading in, a card rising) to its end frame, so contrast
  // is measured on what settles, not on a 260 ms fade. Looping ones (spinners) keep running.
  if (o.settle) await page.evaluate(() => { for (const a of document.getAnimations()) if (Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity)) a.finish(); });
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const all = results.violations.map((v) => ({
    id: v.id, impact: v.impact, help: v.help,
    nodes: v.nodes.slice(0, 8).map((n) => ({ target: n.target.join(" "), summary: n.failureSummary?.split("\n").slice(0, 3).join(" ") })),
    count: v.nodes.length,
  }));
  if (all.length) {
    await info.attach(`axe ${theme} ${path}`, { body: JSON.stringify(all, null, 2), contentType: "application/json" });
    for (const v of all) {
      console.log(`[axe] ${theme} ${path} ${v.impact} ${v.id} ×${v.count}`);
      for (const n of v.nodes) console.log(`  - ${n.target} :: ${n.summary ?? ""}`);
    }
  }
  return all.filter((v) => BLOCKING.has(v.impact ?? ""));
}

test.describe("accessibility (axe, WCAG 2.2 AA)", () => {
  test.skip(({ browserName }) => browserName !== "chromium");
  // Reduced motion shows every demo's finished frame and every reveal in place, so contrast is measured on the
  // settled page instead of mid-animation. One run on the home page keeps the default motion (pause buttons etc.).
  test.use({ reducedMotion: "reduce" });
  // The sample list includes a missing page on purpose: its document 404 is the one expected console error.
  test.use({ allowConsole: [/status of 404 \((Not Found)?\)/] }); // HTTP/2 has no reason phrase: "404 ()"

  test("routes list", async ({ page }) => {
    const routes = await englishRoutes(page);
    expect(routes.length).toBeGreaterThan(10);
  });

  const SAMPLES = ["/signin", "/signup", "/this-page-does-not-exist", "/fr", "/ar", "/ja"];
  for (const theme of ["light", "dark"] as const) {
    test(`sitemap routes + samples have no serious violations (${theme})`, async ({ page }, info) => {
      test.skip(isMobile(info), "desktop project only");
      test.setTimeout(15 * 60_000);
      const routes = [...await englishRoutes(page), ...SAMPLES];
      const failures: string[] = [];
      for (const path of routes) {
        const bad = await scan(page, path, theme, info);
        for (const v of bad) failures.push(`${path} [${theme}] ${v.impact} ${v.id}: ${v.help} (${v.count}) ${v.nodes.map((n) => n.target).join(" | ")}`);
      }
      expect(failures, failures.join("\n")).toEqual([]);
    });
  }

  test.describe("default motion", () => {
    test.use({ reducedMotion: "no-preference" });
    test("home page with live demos", async ({ page }, info) => {
      test.skip(isMobile(info), "desktop project only");
      const bad = await scan(page, "/", "light", info, { settle: true });
      expect(bad.map((v) => `${v.id} ${v.nodes.map((n) => n.target).join(" | ")}`)).toEqual([]);
    });
  });
});
