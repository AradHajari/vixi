// SEO checks on the rendered HTML of every sitemap page (English) and the same pages in a sample of locales:
// titles ≤ 60 and descriptions ≤ 155 characters, no duplicate titles or descriptions within a locale, one <h1>,
// an absolute canonical in the page's own locale, hreflang for all 23 locales + x-default, Open Graph and Twitter
// tags (with an image that loads), and valid JSON-LD (Organization/WebSite/SoftwareApplication on the home page,
// FAQPage where there is an FAQ, BreadcrumbList on deep pages).
import type { APIRequestContext } from "@playwright/test";
import { expect, isMobile, test } from "./fixtures";

const LOCALES = ["en", "fr", "es", "de", "it", "pt-BR", "nl", "sv", "pl", "tr", "ru", "uk", "ja", "ko", "zh-CN", "zh-TW", "hi", "id", "vi", "th", "ar", "fa", "he"];
const SAMPLE = ["en", "fr", "de", "ja", "ar", "hi"];
const LOCALE_PREFIX = new RegExp(`^/(${LOCALES.filter((l) => l !== "en").join("|")})(/|$)`);
const ORIGIN = "https://tavix.dev";

const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const meta = (html: string, attr: "name" | "property", key: string) =>
  decode(html.match(new RegExp(`<meta ${attr}="${key.replace(/[.:]/g, "\\$&")}" content="([^"]*)"`))?.[1] ?? "");
const prefixed = (path: string, l: string) => (l === "en" ? path : `/${l}${path === "/" ? "" : path}`);

async function englishRoutes(request: APIRequestContext): Promise<string[]> {
  const xml = await (await request.get("/sitemap.xml")).text();
  const paths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1].trim()).pathname.replace(/\/+$/, "") || "/");
  return [...new Set(paths)].filter((p) => !LOCALE_PREFIX.test(p));
}

interface Page { path: string; title: string; description: string; html: string }

test.describe("SEO", () => {
  test.skip(({ browserName }) => browserName !== "chromium");

  test("titles, descriptions, canonical, hreflang, social tags and structured data", async ({ page }, info) => {
    test.skip(isMobile(info), "desktop project only");
    test.setTimeout(5 * 60_000);
    const routes = await englishRoutes(page.request);
    expect(routes.length).toBeGreaterThan(15);
    const problems: string[] = [];
    const images = new Set<string>();

    for (const l of SAMPLE) {
      const pages: Page[] = [];
      for (const route of routes) {
        const path = prefixed(route, l);
        const res = await page.request.get(path, { maxRedirects: 0 });
        if (res.status() !== 200) { problems.push(`${path}: HTTP ${res.status()}`); continue; }
        const html = await res.text();
        const head = html.slice(0, html.indexOf("</head>"));
        const title = decode(head.match(/<title>([^<]*)<\/title>/)?.[1] ?? "");
        const description = meta(head, "name", "description");
        pages.push({ path, title, description, html });
        const p = (m: string) => problems.push(`${path}: ${m}`);

        if (!title) p("no <title>");
        else if ([...title].length > 60) p(`title is ${[...title].length} chars: "${title}"`);
        if (!description) p("no meta description");
        else if ([...description].length > 155) p(`description is ${[...description].length} chars`);
        // the sign-in/up forms read the query string, so they render in the browser (no server-side <h1>)
        const h1 = (html.match(/<h1[\s>]/g) ?? []).length;
        if (h1 !== 1 && !/^\/(signin|signup)$/.test(route)) p(`${h1} <h1> elements`);

        const canonical = head.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
        if (canonical !== `${ORIGIN}${path === "/" ? "" : path}`) p(`canonical ${canonical}`);
        const langs = new Map([...head.matchAll(/<link rel="alternate" hrefLang="([^"]+)" href="([^"]+)"/g)].map((m) => [m[1], m[2]]));
        for (const x of [...LOCALES, "x-default"]) {
          const want = `${ORIGIN}${(() => { const q = prefixed(route, x === "x-default" ? "en" : x); return q === "/" ? "" : q; })()}`;
          if (langs.get(x) !== want) p(`hreflang ${x} = ${langs.get(x)} (want ${want})`);
        }
        if (langs.size !== LOCALES.length + 1) p(`${langs.size} hreflang links`);

        for (const k of ["og:title", "og:description", "og:url", "og:image", "og:locale"]) if (!meta(head, "property", k)) p(`no ${k}`);
        for (const k of ["twitter:card", "twitter:title", "twitter:image"]) if (!meta(head, "name", k)) p(`no ${k}`);
        if (meta(head, "property", "og:url") !== canonical) p(`og:url ${meta(head, "property", "og:url")} ≠ canonical`);
        const img = meta(head, "property", "og:image");
        if (img) images.add(img);

        // JSON-LD parses, and the expected types are there
        const types = new Set<string>();
        for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
          try {
            const data = JSON.parse(m[1]);
            for (const d of Array.isArray(data) ? data : [data]) types.add(d["@type"]);
          } catch { p("invalid JSON-LD"); }
        }
        const need = route === "/" ? ["Organization", "WebSite", "SoftwareApplication", "FAQPage"]
          : /^\/(use-cases\/[^/]+|for\/[^/]+)$/.test(route) ? ["BreadcrumbList", "FAQPage"]
          : route === "/pricing" ? ["FAQPage"] : [];
        for (const t of need) if (!types.has(t)) p(`no ${t} JSON-LD`);
      }
      for (const key of ["title", "description"] as const) {
        const seen = new Map<string, string>();
        for (const pg of pages) {
          const v = pg[key];
          if (v && seen.has(v)) problems.push(`[${l}] duplicate ${key} "${v}": ${seen.get(v)} and ${pg.path}`);
          seen.set(v, pg.path);
        }
      }
    }

    // a sample of the share images load (the site origin is swapped for the server under test)
    for (const url of [...images].filter((_, i) => i % 7 === 0)) {
      const u = new URL(url);
      const res = await page.request.get(u.pathname + u.search);
      if (res.status() !== 200 || !(res.headers()["content-type"] ?? "").startsWith("image/png")) problems.push(`og:image ${u.pathname}: HTTP ${res.status()}`);
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  test("robots.txt and the sitemap cover every locale", async ({ page }, info) => {
    test.skip(isMobile(info), "desktop project only");
    const robots = await (await page.request.get("/robots.txt")).text();
    expect(robots).toContain("Sitemap: https://tavix.dev/sitemap.xml");
    expect(robots).toMatch(/Disallow: \/app/);
    const xml = await (await page.request.get("/sitemap.xml")).text();
    const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    const routes = await englishRoutes(page.request);
    expect(urls.length).toBe(routes.length * LOCALES.length);
    expect(xml).toContain("<lastmod>");
    expect(xml).toContain('hreflang="x-default"');
  });
});
