#!/usr/bin/env node
/**
 * Lighthouse on the static export (run `npm run build` first). Serves out/ with scripts/serve.mjs on port 3400,
 * audits each page with the mobile (default) and desktop presets, writes HTML + JSON reports to lighthouse/ and
 * prints the scores. Fails when performance, accessibility, best practices or SEO is under 95.
 * Usage: node scripts/lighthouse.mjs [/path ...]   (default: / and /pricing). Chrome: CHROME_PATH or Playwright's.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const site = path.resolve(import.meta.dirname, "..");
const pages = process.argv.slice(2).length ? process.argv.slice(2) : ["/", "/pricing"];
const outDir = path.join(site, "lighthouse");
fs.mkdirSync(outDir, { recursive: true });

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = path.join(os.homedir(), process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright");
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse() : [];
  for (const d of dirs) {
    for (const rel of [
      "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
      "chrome-linux64/chrome", "chrome-linux/chrome",
    ]) {
      const p = path.join(cache, d, rel);
      if (fs.existsSync(p)) return p;
    }
  }
  throw new Error("No Chrome found: set CHROME_PATH");
}

const server = spawn(process.execPath, [path.join(site, "scripts/serve.mjs"), "3400"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 800));
const chrome = chromePath();
let failed = false;
try {
  for (const page of pages) {
    for (const preset of ["mobile", "desktop"]) {
      const name = `${page === "/" ? "home" : page.slice(1).replace(/\//g, "_")}-${preset}`;
      const args = [
        "-y", "lighthouse@12", `http://localhost:3400${page}`, "--quiet", "--output=json", "--output=html",
        `--output-path=${path.join(outDir, name)}`, "--chrome-flags=--headless=new --no-sandbox",
        "--only-categories=performance,accessibility,best-practices,seo",
        ...(preset === "desktop" ? ["--preset=desktop"] : []),
      ];
      execFileSync("npx", args, { stdio: "inherit", env: { ...process.env, CHROME_PATH: chrome } });
      const report = JSON.parse(fs.readFileSync(path.join(outDir, `${name}.report.json`), "utf8"));
      const scores = Object.fromEntries(Object.entries(report.categories).map(([k, v]) => [k, Math.round(v.score * 100)]));
      console.log(`${page} (${preset}):`, scores);
      if (Object.values(scores).some((s) => s < 95)) failed = true;
    }
  }
} finally {
  server.kill();
}
process.exit(failed ? 1 : 0);
