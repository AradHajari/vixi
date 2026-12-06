// The desktop and phone shells have their own route table (shell/routes.tsx); the website's pages are the source of truth.
// A page that exists on the web but not here lands on "Page not found" in the apps (a new project did, 2026-11-24).
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_ROUTES } from "./routes";

const ROOT = join(__dirname, "../../../../apps/website/app/app");

function pages(dir: string, prefix: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) pages(full, `${prefix}/${name}`, out);
    else if (name === "page.tsx") out.push(prefix || "/");
  }
  return out;
}

const norm = (p: string) => p.replace(/\[\.\.\.\w+\]/g, "*rest").replace(/\[(\w+)\]/g, ":$1").replace(/\/:\w+/g, "/:p");
const known = new Set(APP_ROUTES.map((r) => norm(r.path.replace(/\*rest$/, "*rest"))));

describe("shell routes mirror the website's /app pages", () => {
  const web = pages(ROOT, "/app");
  it("finds the website pages", () => expect(web.length).toBeGreaterThan(20));
  for (const w of web) {
    it(`${w} has a desktop/phone route`, () => expect(known.has(norm(w)), `${w} is missing from APP_ROUTES in shell/routes.tsx`).toBe(true));
  }
});
