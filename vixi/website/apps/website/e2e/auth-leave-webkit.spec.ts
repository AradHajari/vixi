// #93/#121: leaving /signup while the config fetches are pending must not leave an unhandled rejection (seen in WebKit).
// Finding: no promise goes unhandled (getHermes() rejections reach AuthForm's error handler). What WebKit reports is its own
// log line for the load it cancels on navigation, "Fetch API cannot load …/config.json due to access control checks",
// which Playwright surfaces as a pageerror. An AbortController on pagehide does not silence it (tried); only not having
// the /config.json round trip in flight would (packages/ui/src/lib/hermes.ts). So: real rejections fail this spec,
// that one cancelled-load line is allowed.
// Also: the sign-in/up header is server-rendered (Suspense fallback), so it is there before any script runs (LCP).
import { expect, test } from "@playwright/test";

test.use({ browserName: "webkit", permissions: [] });

const CANCELLED_LOAD = /^Fetch API cannot load \S.*\/config\.json due to access control checks\.?$/;

test.describe("auth pages in WebKit", () => {
  test.skip(({ isMobile }) => isMobile, "desktop WebKit only");

  for (const held of ["/config.json", "/v1/config"] as const) for (const how of ["link", "logo", "goto", "back"] as const) for (const end of ["answer", "fail"] as const) {
    test(`leaving /signup during ${held} (${how}, then ${end}) leaves no unhandled rejection`, async ({ page }) => {
      const errors: string[] = [];
      // Playwright splits WebKit's line at its first colon into name ("Fetch API cannot load http") and message.
      page.on("pageerror", (e) => { const line = `${e.name}: ${e.message}`; if (!CANCELLED_LOAD.test(line.split("\n")[0]!)) errors.push(line); });
      await page.addInitScript(() => {
        addEventListener("unhandledrejection", (e) => sessionStorage.setItem("unhandled", `${sessionStorage.getItem("unhandled") ?? ""}|${String((e as PromiseRejectionEvent).reason)}`));
      });
      let release!: () => void;
      const hold = new Promise<void>((r) => { release = r; });
      const re = held === "/config.json" ? /\/config\.json$/ : /\/v1\/config(\?|$)/;
      await page.route(re, async (route) => { await hold; await (end === "fail" ? route.abort("failed") : route.continue()).catch(() => undefined); });
      if (how === "back") await page.goto("/pricing");
      const requested = page.waitForRequest(re);
      await page.goto("/signup");
      await requested;
      if (how === "link") await page.getByRole("contentinfo").getByRole("link", { name: "Terms" }).click();
      else if (how === "logo") await page.getByRole("banner").getByRole("link").first().click();
      else if (how === "goto") await page.goto("/pricing");
      else await page.goBack();
      await page.waitForLoadState("load");
      release();
      await page.waitForTimeout(1500);
      expect(errors).toEqual([]);
      expect(await page.evaluate(() => sessionStorage.getItem("unhandled"))).toBeNull();
    });
  }

  test("the sign-in and sign-up headers render without JavaScript", async ({ browser }) => {
    const ctx = await browser.newContext({ javaScriptEnabled: false });
    const page = await ctx.newPage();
    await page.goto("/signin");
    await expect(page.getByRole("heading", { level: 1, name: "Welcome back" })).toBeVisible();
    await page.goto("/signup");
    await expect(page.getByRole("heading", { level: 1, name: "Create your Vixi" })).toBeVisible();
    await ctx.close();
  });
});
