import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { REDIRECTS } from "../lib/routes";

test("redirects answer 301 to their destination", async ({ request }) => {
  for (const [from, to] of Object.entries(REDIRECTS)) {
    const res = await request.get(from, { maxRedirects: 0 });
    expect(res.status(), from).toBe(301);
    expect(res.headers()["location"], from).toBe(to);
  }
});

test("nginx.conf carries every redirect", () => {
  const conf = fs.readFileSync(path.join(import.meta.dirname, "..", "nginx.conf"), "utf8");
  for (const [from, to] of Object.entries(REDIRECTS)) {
    expect(conf, from).toContain(`location = ${from} { return 301 ${to}; }`);
  }
});

test("sitemap, robots and manifest are served", async ({ request }) => {
  const sitemap = await (await request.get("/sitemap.xml")).text();
  expect(sitemap).toContain("<loc>https://tavix.dev/pricing</loc>");
  expect(await (await request.get("/robots.txt")).text()).toContain("Sitemap: https://tavix.dev/sitemap.xml");
  const manifest = await (await request.get("/manifest.webmanifest")).json();
  expect(manifest.name).toBe("Vixi AI");
  const og = await request.get("/opengraph-image");
  expect(og.status()).toBe(200);
  expect(og.headers()["content-type"]).toBe("image/png");
});
