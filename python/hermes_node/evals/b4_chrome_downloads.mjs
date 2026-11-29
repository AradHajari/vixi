// S13-B4 e2e, part 1: real Google Chrome, its own download manager (a profile whose download folder is DOWNLOADS, no
// CDP download override), downloads the same report.csv three times, changing the content each time. Prints what the
// Vixi extension records (Browser.downloadWillBegin's suggestedFilename per download, oldest first, with seconds_ago) and
// the names Chrome really saved. PW_FROM: a folder with node_modules/playwright-core.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
const require = createRequire(process.env.PW_FROM + "/");
const { chromium } = require("playwright-core");
const dir = process.env.DOWNLOADS;
let n = 0;
const srv = http.createServer((req, res) => {
  if (req.url === "/report.csv") { n++; res.writeHead(200, { "content-type": "text/csv", "content-disposition": "attachment; filename=report.csv" }); res.end(`item,qty\nversion,${n}\n`); return; }
  res.writeHead(200, { "content-type": "text/html" }); res.end('<a id="dl" href="/report.csv">Export CSV</a>');
}).listen(0, "127.0.0.1");
await new Promise((r) => srv.once("listening", r));
const base = `http://127.0.0.1:${srv.address().port}`;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "b4-chrome-"));
fs.mkdirSync(path.join(profile, "Default"));
fs.writeFileSync(path.join(profile, "Default", "Preferences"), JSON.stringify({ download: { default_directory: dir, prompt_for_download: false, directory_upgrade: true } }));
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", `--user-data-dir=${profile}`,
  `--remote-debugging-port=${port}`, "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
let b;
for (let i = 0; i < 50 && !b; i++) { try { b = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await new Promise((r) => setTimeout(r, 200)); } }
const p = b.contexts()[0].pages()[0] ?? await b.contexts()[0].newPage();
const cdp = await b.newBrowserCDPSession();
const seen = new Map();
await cdp.send("Browser.setDownloadBehavior", { behavior: "default", eventsEnabled: true });   // events only; Chrome decides
cdp.on("Browser.downloadWillBegin", (e) => seen.set(e.guid, { name: e.suggestedFilename, url: e.url, at: Date.now(), state: "in_progress" }));
cdp.on("Browser.downloadProgress", (e) => { const d = seen.get(e.guid); if (d && e.state === "completed") { d.state = "completed"; d.bytes = e.totalBytes; } });
await p.goto(base);
for (let i = 0; i < 3; i++) {
  await p.click("#dl");
  const t0 = Date.now();
  while ([...seen.values()].filter((d) => d.state === "completed").length < i + 1 && Date.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 1200));
}
const downloads = [...seen.values()].map((d) => ({ name: d.name, url: d.url, state: d.state, bytes: d.bytes, seconds_ago: Math.round((Date.now() - d.at) / 1000) }));
console.log(JSON.stringify({ extension_result: { ok: true, result: { downloads } }, saved_files: fs.readdirSync(dir).sort() }));
await b.close().catch(() => {}); srv.close();
const exited = new Promise((r) => chrome.once("exit", r));
chrome.kill("SIGTERM"); await exited;
try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch {}
