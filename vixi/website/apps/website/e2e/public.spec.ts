import type { Page } from "@playwright/test";
import { EDGE, LIVE, expect, isMobile, shot, test } from "./fixtures";

const PAGES = [
  { path: "/", name: "landing", heading: /Vixi/ },
  { path: "/pricing", name: "pricing", heading: /^Simple pricing\.?$/ },
  { path: "/downloads", name: "downloads", heading: /^Get Vixi everywhere\.?$/ },
  { path: "/docs", name: "docs", heading: "Docs & help" },
  { path: "/privacy", name: "privacy", heading: "Privacy policy" },
  { path: "/support", name: "support", heading: "Support" },
  { path: "/terms", name: "terms", heading: "Terms of service" },
  { path: "/delete-account", name: "delete-account", heading: "Delete your account" },
  { path: "/status", name: "status", heading: "Service status" },
  { path: "/signin", name: "signin", heading: "Welcome back" },
  { path: "/signup", name: "signup", heading: "Create your Vixi" },
];

/** Public routes from /sitemap.xml, as paths on the server under test (the sitemap's host may be the production one). */
async function sitemapPaths(page: Page): Promise<string[]> {
  const res = await page.request.get("/sitemap.xml");
  expect(res.status()).toBe(200);
  const xml = await res.text();
  const paths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1].trim()).pathname.replace(/\/+$/, "") || "/");
  expect(paths.length).toBeGreaterThan(5);
  // The sitemap lists every page in all 23 locales; these crawls cover the English (unprefixed) pages, and
  // e2e/i18n.spec.ts samples the other locales.
  const LOCALE_PREFIX = /^\/(fr|es|de|it|pt-BR|nl|sv|pl|tr|ru|uk|ja|ko|zh-CN|zh-TW|hi|id|vi|th|ar|fa|he)(\/|$)/;
  return [...new Set(paths)].filter((p) => !LOCALE_PREFIX.test(p));
}

/** Pages crawled at once by the sitemap tests: fast, without starving a busy machine. */
const CRAWL_PARALLEL = 4;
const LINK_PARALLEL = 16;

/** Runs `fn` over `items` with at most `n` in flight. */
async function pool<T>(items: readonly T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]!);
  }));
}

test.describe("public site", () => {
  for (const p of PAGES) {
    test(`${p.name} renders without console errors`, async ({ page }, info) => {
      const res = await page.goto(p.path);
      expect(res?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1, name: p.heading })).toBeVisible();
      await expect(page).toHaveTitle(/Vixi/);
      if (p.name === "status") await expect(page.getByTestId("status-summary")).toHaveText("All systems operational");
      await page.waitForLoadState("networkidle");
      await shot(page, "W6.1", p.name, info, { fullPage: true });
    });
  }

  test("landing has the product sections", async ({ page }) => {
    await page.goto("/");
    const h1 = page.locator("h1").first();
    await expect(h1).toBeVisible();
    await expect(h1).toContainText(/Vixi/);
    for (const id of ["features", "demos", "memory", "security", "integrations"]) {
      const section = page.locator(`#${id}`);
      await expect(section, `#${id} exists`).toHaveCount(1);
      await section.scrollIntoViewIfNeeded();
      await expect(section).toBeVisible();
      expect((await section.innerText()).trim().length, `#${id} has content`).toBeGreaterThan(20);
    }
  });

  test("everyday tasks: code-built result cards (no photos), arrows step through them", async ({ page }) => {
    await page.goto("/");
    const section = page.locator("#features");
    await section.scrollIntoViewIfNeeded();
    const cards = section.locator("article.ev");
    await expect(cards).toHaveCount(8);
    await expect(section.locator("img, picture, video")).toHaveCount(0);
    await expect(cards.first()).toHaveClass(/is-in/);
    await expect(cards.first().locator(".ev-done")).toContainText("PR opened");
    await expect(cards.nth(1).locator(".ev-done")).toContainText("Paid");
    const row = section.locator("[data-gallery-root]");
    const prev = section.getByRole("button", { name: "Previous" });
    const next = section.getByRole("button", { name: "Next" });
    await expect(prev).toBeDisabled();
    await next.click();
    await expect.poll(() => row.evaluate((el) => Math.abs(el.scrollLeft))).toBeGreaterThan(100);
    await expect(prev).toBeEnabled();
  });

  for (const width of [320, 390]) {
    test(`landing hero fits a ${width}px phone with reduced motion`, async ({ browser }, info) => {
      test.skip(isMobile(info), "sets its own viewport; runs once");
      const ctx = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: "reduce", baseURL: info.project.use.baseURL });
      const page = await ctx.newPage();
      await page.goto("/");
      await page.waitForLoadState("networkidle");
      const m = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        iw: window.innerWidth,
        h1: document.querySelector("h1")!.getBoundingClientRect().right,
      }));
      expect(m.sw, "no horizontal page scroll").toBeLessThanOrEqual(m.iw);
      expect(m.h1, "headline inside the viewport").toBeLessThanOrEqual(m.iw);
      await ctx.close();
    });
  }

  test("every sitemap route renders with an h1 and no broken internal links", async ({ page }, info) => {
    test.skip(isMobile(info), "route crawl runs once, on desktop");
    // Live: ~900 distinct internal links over the internet (TTFB ~0.6 s), so give the crawl room.
    test.setTimeout(LIVE ? 360_000 : 120_000);
    const routes = await sitemapPaths(page);
    const links = new Set<string>();
    const failures: string[] = [];
    const origin = new URL(info.project.use.baseURL as string).origin;
    await pool(routes, CRAWL_PARALLEL, async (path) => {
      const p = await page.context().newPage();
      try {
        const res = await p.goto(path, { waitUntil: "domcontentloaded", timeout: 30_000 });
        if (res?.status() !== 200) { failures.push(`${path} → ${res?.status()}`); return; }
        await p.locator("h1").first().waitFor({ timeout: 10_000 }).catch(() => undefined); // sign-in/up render client-side after hydration
        if ((await p.locator("h1").count()) < 1) failures.push(`${path}: no <h1>`);
        // A link inside an SVG (the docs' diagrams) has an object for href, not a string: resolve it the way the browser does.
        const hrefs = await p.locator("a[href]").evaluateAll((as) => as.map((a) => {
          const h = (a as HTMLAnchorElement).href as unknown;
          return typeof h === "string" ? h : new URL((h as SVGAnimatedString).baseVal, document.baseURI).href;
        }));
        for (const href of hrefs) {
          const u = new URL(href);
          if (u.origin !== origin) continue; // external
          if (u.protocol !== "http:" && u.protocol !== "https:") continue;
          if (u.pathname === "/app" || u.pathname.startsWith("/app/")) continue; // signed-in app deep links
          // Installers (/files, /dl) are published next to the deployed site by scripts/ship, not part of a local build.
          if (!LIVE && /^\/(files|dl)\//.test(u.pathname)) continue;
          links.add(u.pathname);
        }
      } catch (e) {
        failures.push(`${path}: ${(e as Error).message.split("\n")[0]}`);
      } finally {
        await p.close();
      }
    });
    // HEAD: the status is all that matters, and a page's HTML can be 500 KB. Many in flight: these are cheap requests.
    await pool([...links], LINK_PARALLEL, async (path) => {
      try {
        let r = await page.request.head(path, { maxRedirects: 5, timeout: 15_000 });
        if (r.status() === 405) r = await page.request.get(path, { maxRedirects: 5, timeout: 15_000 });
        if (r.status() === 404 || r.status() >= 500) failures.push(`link ${path} → ${r.status()}`);
      } catch (e) {
        failures.push(`link ${path}: ${(e as Error).message.split("\n")[0]}`);
      }
    });
    expect(failures, `checked ${routes.length} routes and ${links.size} internal links`).toEqual([]);
  });

  test("no page shows an old name (Hermes outside /docs, hermes-node, Auxi)", async ({ page }, info) => {
    test.skip(isMobile(info), "runs once, on desktop");
    test.setTimeout(120_000);
    const offenders: string[] = [];
    await pool(await sitemapPaths(page), CRAWL_PARALLEL, async (path) => {
      const p = await page.context().newPage();
      try {
        const res = await p.goto(path, { waitUntil: "load", timeout: 30_000 });
        if (res?.status() !== 200) return; // reported by the crawl test
        await p.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
        // Owner's call (2026-12-03): /docs may name Hermes, for the upstream credit ("Hermes Agent, an open-source agent
        // from Nous Research") and real code identifiers (`HermesClient`, `@hermes/client`). "hermes-node" (the command
        // users type is vixi-node) and Auxi stay forbidden there too; every other page may not say Hermes at all.
        const docs = path === "/docs" || path.startsWith("/docs/");
        const hits = await p.evaluate((docs) => {
          // Code blocks are scanned too: the connector command users type is vixi-node, never hermes-node.
          const clone = document.body.cloneNode(true) as HTMLElement;
          document.body.appendChild(clone);
          clone.style.cssText = "position:absolute;left:-99999px;top:0;width:1200px";
          const text = clone.innerText;
          clone.remove();
          const attrs = [...document.querySelectorAll("[alt],[aria-label],[title]")].flatMap((el) => ["alt", "aria-label", "title"].map((a) => el.getAttribute(a) ?? ""));
          const lines = [...text.split("\n"), document.title, ...attrs].filter((l) => (!docs && /Hermes/.test(l)) || /hermes-node/i.test(l) || /\bauxi\b/i.test(l));
          return lines.slice(0, 3);
        }, docs);
        if (hits.length) offenders.push(`${path}: ${hits.join(" | ")}`);
      } finally {
        await p.close();
      }
    });
    expect(offenders).toEqual([]);
  });

  test("no beta pricing or free-demo wording anywhere; legal pages are not marked draft", async ({ page }) => {
    for (const p of ["/", "/pricing", "/docs", "/terms", "/privacy", "/signup"]) {
      await page.goto(p);
      const text = await page.locator("body").innerText();
      expect(text, p).not.toMatch(/free in beta|free while in beta|the beta is free|placeholder|free demo|prices are TBD/i);
      // Consumer plans speak in intelligence levels; only the Vixi AI for Work plans (/pricing#work) name their default model.
      const consumer = await page.locator("body").evaluate((b: HTMLElement) => {
        const teams = b.querySelector<HTMLElement>("#work");
        if (teams) teams.style.display = "none";
        const t = b.innerText;
        if (teams) teams.style.display = "";
        return t;
      });
      expect(consumer, p).not.toMatch(/claude-|haiku|sonnet|opus/i);
    }
    for (const p of ["/privacy", "/terms"]) {
      await page.goto(p);
      expect(await page.locator("body").innerText(), p).not.toMatch(/\bdraft\b/i);
    }
    await page.goto("/pricing");
    for (const p of ["free", "plus", "pro"]) await expect(page.getByTestId(`plan-${p}`)).toBeVisible();
    await expect(page.getByTestId("cta-plus")).toHaveAttribute("href", "/signup?plan=plus&interval=month");
    await expect(page.getByTestId("cta-free")).toHaveAttribute("href", "/signup");
    await page.goto("/terms#fees");
    await expect(page.getByRole("heading", { name: "7. Plans, fees and the free trial" })).toBeVisible();
    await expect(page.getByText(/non-refundable.*except where required by law/)).toBeVisible();
  });

  test("downloads: installers under /files, Linux server snippet behind a disclosure", async ({ page }, info) => {
    await page.goto("/downloads");
    // Android visitors (the mobile project is a Pixel) also get the APK as the primary download at the top.
    const apk = page.getByRole("link", { name: "Download APK" });
    await expect(apk).toHaveCount(isMobile(info) ? 2 : 1);
    for (const a of await apk.all()) await expect(a).toHaveAttribute("href", "/files/vixi-ai.apk");
    if (isMobile(info)) await expect(page.getByTestId("download-primary")).toHaveAttribute("href", "/files/vixi-ai.apk");
    await expect(page.getByRole("region", { name: "iPhone" })).toContainText("App Store release is coming");
    await expect(page.getByRole("region", { name: "macOS" }).getByRole("link")).toHaveAttribute("href", "/files/vixi-ai-mac.zip");
    await expect(page.getByRole("region", { name: "Windows" }).getByRole("link")).toHaveAttribute("href", "/files/vixi-ai-windows-setup.exe");
    await expect(page.getByTestId("download-linux-appimage")).toHaveAttribute("href", "/files/vixi-ai-linux.AppImage");
    await expect(page.getByTestId("download-linux-deb")).toHaveAttribute("href", "/files/vixi-ai-linux.deb");
    const cli = page.getByTestId("downloads-server-cli");               // the server CLI is collapsed under the app tiles
    await expect(cli.locator("pre")).toBeHidden();
    await cli.getByText("Servers without a screen (advanced)").click();
    await expect(cli.locator("pre")).toContainText("vixi-node login");
    await expect(page.getByTestId("downloads-chrome").getByTestId("chrome-download")).toHaveAttribute("href", "/dl/vixi-ai-chrome.zip");
    await expect(page.getByTestId("downloads-safari").getByTestId("safari-download")).toHaveAttribute("href", "/files/vixi-ai-mac.zip");
    await expect(page.getByTestId("downloads-safari")).not.toContainText("vixi-node");
    const script = await page.evaluate(async () => { const r = await fetch("/install/node.sh"); return { ok: r.ok, text: await r.text() }; });
    expect(script.ok).toBe(true);
    expect(script.text).toMatch(/^#!\/bin\/sh/);
  });

  test("status page checks api and edge", async ({ page }) => {
    await page.goto("/status");
    await expect(page.getByText("Sign-in & account")).toBeVisible();
    if (EDGE) await expect(page.getByText("Chat & voice")).toBeVisible();
    await expect(page.getByText("Operational").first()).toBeVisible();
  });

  test("status page: the check rows are in the server HTML, so results don't shift the page", async ({ page }) => {
    const html = await (await page.request.get("/status")).text();
    expect(html.match(/data-check="(web|api|edge)"/g)?.length).toBe(3);
    await page.goto("/status");
    const footer = page.locator("footer");
    const before = (await footer.boundingBox())!.y;
    await expect(page.getByTestId("status-summary")).not.toHaveText("Checking…");
    await expect(page.locator("[data-check]")).toHaveCount(EDGE ? 3 : 2);
    if (EDGE) expect((await footer.boundingBox())!.y).toBe(before);
  });

  test("navigation works (mobile menu on phones)", async ({ page }, info) => {
    await page.goto("/");
    if (isMobile(info)) {
      await page.getByRole("button", { name: "Open menu" }).click();
      await shot(page, "W6.1", "mobile-menu", info);
      await page.getByRole("navigation", { name: "Mobile" }).getByRole("link", { name: "Pricing" }).click();
    } else {
      await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Pricing" }).click();
    }
    await expect(page).toHaveURL(/\/pricing$/);
    await page.goto("/help");
    await expect(page).toHaveURL(/\/docs$/);
  });

  test("theme toggle: light by default, dark persists", async ({ page }, info) => {
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.getByRole("button", { name: "Switch to dark mode" }).filter({ visible: true }).first().click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await shot(page, "W6.1", "landing-dark", info);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.getByRole("button", { name: "Switch to light mode" }).filter({ visible: true }).first().click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  });

  test("keyboard: skip link and focusable nav", async ({ page, browserName }, info) => {
    test.skip(isMobile(info), "keyboard nav on desktop");
    test.skip(browserName === "webkit", "WebKit's Tab skips links unless the 'Press Tab to highlight each item' setting is on");
    await page.goto("/");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  });
});
