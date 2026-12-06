#!/usr/bin/env node
/**
 * A tiny static server for out/ that behaves like nginx.conf: /path → path.html or path/index.html, redirects from
 * redirects.json (301), extensionless metadata images served as PNG, 404.html with status 404.
 * Used by `npm start` and the Playwright tests. Usage: node scripts/serve.mjs [port]
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";

const root = path.resolve(import.meta.dirname, "../out");
const port = Number(process.argv[2] || process.env.PORT || 3200);
const redirects = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../redirects.json"), "utf8"));
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".txt": "text/plain; charset=utf-8", ".xml": "application/xml", ".svg": "image/svg+xml", ".png": "image/png",
  ".webp": "image/webp", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json",
  ".mp4": "video/mp4", ".webm": "video/webm", ".sh": "text/plain; charset=utf-8", ".ps1": "text/plain; charset=utf-8", ".cmd": "text/plain; charset=utf-8",
};

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

function resolve(urlPath) {
  const clean = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, "");
  const base = path.join(root, clean);
  if (!base.startsWith(root)) return null;
  for (const c of [base, `${base}.html`, path.join(base, "index.html")]) if (isFile(c)) return c;
  return null;
}

http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const p = url.pathname.length > 1 ? url.pathname.replace(/\/$/, "") : "/";
  if (redirects[p]) { res.writeHead(301, { Location: redirects[p] }); res.end(); return; }
  const file = resolve(p);
  if (!file) {
    res.writeHead(404, { "Content-Type": TYPES[".html"] });
    fs.createReadStream(path.join(root, "404.html")).pipe(res);
    return;
  }
  const ext = path.extname(file);
  const type = TYPES[ext] ?? (/(opengraph-image|twitter-image|icon|apple-icon)[^/]*$/.test(file) ? "image/png" : "application/octet-stream");
  const headers = { "Content-Type": type, "Cache-Control": p.startsWith("/_next/static/") ? "public, max-age=31536000, immutable" : "no-cache" };
  // gzip text like nginx.conf does, so local Lighthouse runs measure realistic transfer sizes.
  if (/text|javascript|json|xml|svg/.test(type) && /\bgzip\b/.test(req.headers["accept-encoding"] ?? "")) {
    res.writeHead(200, { ...headers, "Content-Encoding": "gzip", Vary: "Accept-Encoding" });
    fs.createReadStream(file).pipe(zlib.createGzip()).pipe(res);
    return;
  }
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log(`serving out/ on http://localhost:${port}`));
