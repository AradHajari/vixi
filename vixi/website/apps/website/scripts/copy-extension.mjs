// Build hook (prebuild): bundle the built Vixi AI for Chrome extension (apps/browser-extension/dist) into
// lib/generated/extension-files.json. The /dl/vixi-ai-chrome.zip route zips it on request and adds a
// `server.json` naming this site, so the download installs pointed at the environment it came from.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "../browser-extension/dist");
const out = join(root, "lib/generated/extension-files.json");

const walk = (d) => readdirSync(d).sort().flatMap((e) => (statSync(join(d, e)).isDirectory() ? walk(join(d, e)) : [join(d, e)]));

let bundle = { version: null, files: [] };
if (existsSync(join(dist, "manifest.json"))) {
  const files = walk(dist).filter((p) => !p.endsWith("server.json"))
    .map((p) => ({ path: relative(dist, p).split(sep).join("/"), b64: readFileSync(p).toString("base64") }));
  bundle = { version: JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8")).version, files };
  console.log(`[copy-extension] bundled ${files.length} files of Hermes for Chrome ${bundle.version}`);
} else {
  console.log(`[copy-extension] ${dist} not built; /dl/vixi-ai-chrome.zip will answer 404`);
}
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(bundle));
