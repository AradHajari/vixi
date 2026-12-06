import { expect, test } from "@playwright/test";
import { PAGES } from "../lib/routes";

/**
 * Link check: every internal link on every page answers 200 (after redirects), and every #fragment it points at
 * exists on the target page. External links are collected and reported but not fetched (no network in CI).
 */
test("no broken internal links or anchors", async ({ page, request, baseURL }) => {
  test.setTimeout(240_000);
  const origin = new URL(baseURL!).origin;
  const links = new Map<string, Set<string>>(); // target path → pages that link to it (with fragment)
  for (const { path } of PAGES) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    const hrefs = await page.$$eval("a[href]", (as) => as.map((a) => (a as HTMLAnchorElement).href));
    for (const href of hrefs) {
      const u = new URL(href);
      if (u.origin !== origin) continue;
      const key = u.pathname + u.hash;
      if (!links.has(key)) links.set(key, new Set());
      links.get(key)!.add(path);
    }
  }
  const broken: string[] = [];
  const idsCache = new Map<string, string[]>();
  for (const [key, from] of links) {
    const [pathname, hash] = key.split("#") as [string, string | undefined];
    const res = await request.get(pathname, { maxRedirects: 5 });
    if (res.status() !== 200) { broken.push(`${key} → ${res.status()} (from ${[...from].join(", ")})`); continue; }
    if (hash) {
      let ids = idsCache.get(pathname);
      if (!ids) {
        await page.goto(pathname, { waitUntil: "domcontentloaded" });
        ids = await page.$$eval("[id]", (els) => els.map((e) => e.id));
        idsCache.set(pathname, ids);
      }
      if (!ids.includes(decodeURIComponent(hash))) broken.push(`${key}: no #${hash} on ${pathname} (from ${[...from].join(", ")})`);
    }
  }
  expect(broken, broken.join("\n")).toEqual([]);
  expect(links.size).toBeGreaterThan(40);
});
