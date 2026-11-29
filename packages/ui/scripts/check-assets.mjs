// Fails the build when the built app points at a file that isn't in it: node check-assets.mjs <dist folder>
// Checks url() in CSS, src/href in HTML, the asset paths written in the JS, and the mascot's images, whose paths are put
// together at runtime (brand/responsive.tsx offers AVIF first, and <picture> does not fall back when that one is missing).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? "dist");
const files = readdirSync(root, { recursive: true }).map(String).filter((f) => statSync(path.join(root, f)).isFile());
const has = (p) => existsSync(p) && statSync(p).isFile();
const missing = new Set();
let checked = 0;

function check(ref, from, bases) {
  if (!ref || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) return;
  const clean = decodeURI(ref.split(/[?#]/)[0]);
  checked++;
  if (!(clean.startsWith("/") ? [root] : bases).some((b) => has(path.join(b, clean)))) missing.add(`${ref} (in ${from})`);
}

for (const f of files) {
  const dir = path.dirname(path.join(root, f));
  if (f.endsWith(".css")) for (const m of readFileSync(path.join(root, f), "utf8").matchAll(/url\(\s*["']?([^"')]+)/g)) check(m[1], f, [dir]);
  else if (f.endsWith(".html")) for (const m of readFileSync(path.join(root, f), "utf8").matchAll(/\s(?:src|href)="([^"]+)"/g)) check(m[1], f, [dir]);
  // Vite writes the files a lazy part needs as "assets/…", from the root.
  else if (/\.m?js$/.test(f)) for (const m of readFileSync(path.join(root, f), "utf8").matchAll(/["'`](\/?(?:assets|brand|pdfjs)\/[\w./@-]+\.[a-z0-9]{2,5})(?:\?[^"'`]*)?["'`]/g)) check(m[1], f, [root, dir]);
}

for (const dir of ["brand/mascot", "brand/mascot-dark"]) {
  const poses = files.filter((f) => path.dirname(f) === path.normalize(dir) && /\.(?:webp|avif)$/.test(f)).map((f) => path.parse(f).name);
  if (!poses.length) missing.add(`${dir}/ (no images)`);
  for (const pose of new Set(poses)) for (const w of ["", "96/", "192/", "320/", "512/"]) for (const ext of ["avif", "webp"]) check(`/${dir}/${w}${pose}.${ext}`, "brand/responsive.tsx", []);
}

if (missing.size) {
  console.error(`check-assets: ${missing.size} file(s) the app points at are not in the build:\n${[...missing].slice(0, 20).map((m) => `  ${m}`).join("\n")}`);
  process.exit(1);
}
console.log(`check-assets: ${checked} references, all in the build`);
