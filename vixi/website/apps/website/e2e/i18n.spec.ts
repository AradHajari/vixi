import type { Page } from "@playwright/test";
import { expect, isMobile, test } from "./fixtures";

/** The 23 locales (lib/i18n/config.ts); e2e can't import app code, so the list is repeated here. */
const LOCALES = ["en", "fr", "es", "de", "it", "pt-BR", "nl", "sv", "pl", "tr", "ru", "uk", "ja", "ko", "zh-CN", "zh-TW", "hi", "id", "vi", "th", "ar", "fa", "he"];
const RTL = ["ar", "fa", "he"];

async function hreflangs(page: Page) {
  return page.locator('link[rel="alternate"][hreflang]').evaluateAll((ls) => Object.fromEntries(ls.map((l) => [l.getAttribute("hreflang"), new URL((l as HTMLLinkElement).href).pathname])));
}

const canonical = (page: Page) => page.locator('link[rel="canonical"]').evaluate((l) => new URL((l as HTMLLinkElement).href).pathname);

test.describe("i18n", () => {
  test("/fr renders in French with lang, canonical and hreflang", async ({ page }) => {
    const res = await page.goto("/fr");
    expect(res?.status()).toBe(200);
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
    await expect(page.locator("h1").first()).toBeVisible();
    expect(await canonical(page)).toBe("/fr");
    const alt = await hreflangs(page);
    expect(Object.keys(alt).sort()).toEqual([...LOCALES, "x-default"].sort());
    expect(alt.en).toBe("/");
    expect(alt["x-default"]).toBe("/");
    expect(alt["pt-BR"]).toBe("/pt-BR");
    await expect(page.locator('meta[property="og:locale"]')).toHaveAttribute("content", "fr_FR");
  });

  for (const l of RTL) {
    test(`/${l} is right-to-left`, async ({ page }) => {
      await page.goto(`/${l}/pricing`);
      await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
      await expect(page.locator("html")).toHaveAttribute("lang", l);
      await expect(page.locator("h1").first()).toBeVisible();
      const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      expect(m.sw, "no horizontal page scroll in RTL").toBeLessThanOrEqual(m.iw);
    });
  }

  test("English stays unprefixed and /en/… redirects to it", async ({ page }) => {
    const res = await page.goto("/en/about");
    expect(new URL(page.url()).pathname).toBe("/about");
    expect(res?.status()).toBe(200);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    expect(await canonical(page)).toBe("/about");
    expect((await hreflangs(page))["zh-TW"]).toBe("/zh-TW/about");
    await page.goto("/pt-br/pricing");
    expect(new URL(page.url()).pathname).toBe("/pt-BR/pricing");
  });

  test("the switcher changes the language, keeps the path and remembers the choice", async ({ page }) => {
    await page.goto("/pricing#faq");
    const button = page.locator('[data-language-switcher="header"] button');
    await button.click();
    await page.locator('[data-language-switcher="header"]').getByRole("link", { name: "Français" }).click();
    await expect(page).toHaveURL(/\/fr\/pricing#faq$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    expect((await page.context().cookies()).find((c) => c.name === "tavix-locale")?.value).toBe("fr");
    // The saved choice wins on the next unprefixed visit.
    await page.goto("/security");
    await expect(page).toHaveURL(/\/fr\/security$/);
    // Back to English from the footer.
    const footer = page.locator('[data-language-switcher="footer"]');
    await footer.scrollIntoViewIfNeeded();
    await footer.locator("button").click();
    await footer.getByRole("link", { name: "English" }).click();
    await expect(page).toHaveURL(/\/security$/);
    expect(new URL(page.url()).pathname).toBe("/security");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.goto("/");
    expect(new URL(page.url()).pathname).toBe("/");
  });

  test("the switcher works from the keyboard", async ({ page }, info) => {
    test.skip(isMobile(info), "keyboard on desktop");
    await page.goto("/");
    const sw = page.locator('[data-language-switcher="header"]');
    await sw.locator("button").focus();
    await page.keyboard.press("Enter");
    await expect(sw.getByRole("link", { name: "English" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(sw.getByRole("link", { name: "Français" })).toBeFocused();
    await page.keyboard.press("End");
    await expect(sw.getByRole("link", { name: "עברית" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(sw.locator("button")).toBeFocused();
    await expect(sw.getByRole("link", { name: "Français" })).toBeHidden();
  });

  test("Accept-Language picks the first visit's language; an English cookie overrides it", async ({ browser }, info) => {
    test.skip(isMobile(info), "runs once");
    const ctx = await browser.newContext({ locale: "de-DE", baseURL: info.project.use.baseURL });
    const page = await ctx.newPage();
    await page.goto("/downloads");
    expect(new URL(page.url()).pathname).toBe("/de/downloads");
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    await ctx.addCookies([{ name: "tavix-locale", value: "en", url: info.project.use.baseURL as string }]);
    await page.goto("/downloads");
    expect(new URL(page.url()).pathname).toBe("/downloads");
    await ctx.close();
  });

  test("unlocalized routes keep working", async ({ page }, info) => {
    test.skip(isMobile(info), "runs once");
    for (const p of ["/config.json", "/install/node.sh", "/robots.txt", "/manifest.webmanifest", "/icon.svg"]) {
      const r = await page.request.get(p, { headers: { "accept-language": "fr" }, maxRedirects: 0 });
      expect(r.status(), p).toBe(200);
    }
    const sitemap = await (await page.request.get("/sitemap.xml")).text();
    expect(sitemap).toContain("/fr/pricing</loc>");
    expect(sitemap).toContain('hreflang="ar"');
    expect(sitemap).toContain('hreflang="x-default"');
    await page.goto("/fr/help");
    await expect(page).toHaveURL(/\/fr\/docs$/);
    // The home OG image lives in the (site) route group, so Next serves it under a hashed name: read it from the page.
    await page.goto("/fr");
    const ogUrl = await page.locator('meta[property="og:image"]').first().getAttribute("content");
    expect(ogUrl).toMatch(/\/fr\/opengraph-image/);
    const og = await page.request.get(new URL(ogUrl!).pathname, { maxRedirects: 0 });
    expect(og.status()).toBe(200);
    expect(og.headers()["content-type"]).toContain("image/png");
  });

  test.describe(() => {
    // Chromium over HTTP/2 logs "404 ()" (no reason phrase); over HTTP/1.1 "404 (Not Found)".
    test.use({ allowConsole: [/status of 404 \((Not Found)?\)/] });
    test("a missing page is a 404 in the visitor's language", async ({ page }, info) => {
      test.skip(isMobile(info), "runs once");
      const res = await page.goto("/ja/no-such-page");
      expect(res?.status()).toBe(404);
      await expect(page.locator("html")).toHaveAttribute("lang", "ja");
      await expect(page.locator("h1")).toBeVisible();
    });
  });

  test("long legal titles fit a 360 px phone (de, ru)", async ({ browser }, info) => {
    test.skip(isMobile(info), "sets its own viewport; runs once");
    const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, baseURL: info.project.use.baseURL });
    const page = await ctx.newPage();
    for (const path of ["/de/privacy", "/de/terms", "/ru/privacy"]) {
      await page.goto(path);
      const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, h1: document.querySelector("h1")!.getBoundingClientRect().right }));
      expect(m.sw, `${path}: no horizontal page scroll`).toBeLessThanOrEqual(m.iw);
      expect(m.h1, `${path}: title inside the viewport`).toBeLessThanOrEqual(m.iw);
    }
    await ctx.close();
  });

  test("a sample of pages renders in every script with its own canonical", async ({ page }, info) => {
    test.skip(isMobile(info), "runs once");
    test.setTimeout(120_000);
    const failures: string[] = [];
    for (const l of ["fr", "ru", "ja", "zh-TW", "hi", "th", "ar", "he"]) {
      for (const p of ["/", "/use-cases/email", "/for/students", "/security", "/signin"]) {
        const url = p === "/" ? `/${l}` : `/${l}${p}`;
        const res = await page.goto(url, { waitUntil: "domcontentloaded" });
        if (res?.status() !== 200) { failures.push(`${url} → ${res?.status()}`); continue; }
        if ((await page.locator("html").getAttribute("lang")) !== l) failures.push(`${url}: lang`);
        if ((await page.locator("h1").count()) < 1) failures.push(`${url}: no h1`);
        if ((await canonical(page)) !== url) failures.push(`${url}: canonical ${await canonical(page)}`);
        const internal = await page.locator("main a[href^='/']").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
        const leaked = internal.filter((h) => !h.startsWith(`/${l}`) && !h.startsWith("/app") && !/\.[a-z0-9]{2,5}$/i.test(h.split(/[?#]/)[0]));
        if (leaked.length) failures.push(`${url}: unlocalized links ${leaked.slice(0, 3).join(", ")}`);
      }
    }
    expect(failures).toEqual([]);
  });
});
