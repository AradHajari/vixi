#!/usr/bin/env node
// Builds src/i18n/catalog.json for the Expo app from the website catalogs (apps/app-assets/messages/app/*.json).
// The app writes its English in the source, so the key is the English string: a source string that equals an en.json value
// (plain text, no ICU placeholders or tags) gets that key's translation in every other locale. Strings the app has and the
// website does not are in src/i18n/extra/<locale>.json (same shape: { "English": "Translation" }), which win over the website.
// Run: node apps/mobile/scripts/build-i18n.mjs  (writes catalog.json; prints the English strings that have no translation yet)
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const msgDir = join(root, "..", "website", "messages", "app");
const flat = (o, p = "", out = {}) => { for (const [k, v] of Object.entries(o)) typeof v === "object" && v ? flat(v, p + k + ".", out) : (out[p + k] = v); return out; };
// Pools: the app catalog plus the website's sign-in / common / footer strings (Sign in, Forgot password?, Terms ...).
const load = (f) => {
  const main = JSON.parse(readFileSync(join(msgDir, "..", f), "utf8"));
  const out = flat(JSON.parse(readFileSync(join(msgDir, f), "utf8")).app ?? {});
  for (const ns of ["auth", "common", "footer"]) Object.assign(out, flat(main[ns] ?? {}, `site.${ns}.`));
  return out;
};
const plain = (s) => typeof s === "string" && !/[{}<>]/.test(s);

// every string literal in the app source
const files = [];
(function walk(d) { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) { if (n !== "i18n") walk(p); } else if (/\.tsx?$/.test(n) && !/\.test\./.test(n)) files.push(p); } })(join(root, "src"));
const src = files.map((f) => readFileSync(f, "utf8")).join("\n");
const lits = new Set();
for (const m of src.matchAll(/"((?:[^"\\\n]|\\.)+)"|'((?:[^'\\\n]|\\.)+)'|`([^`$\n]+)`/g)) lits.add((m[1] ?? m[2] ?? m[3]).replace(/\\(["'`])/g, "$1"));
for (const m of src.matchAll(/>\s*([^<>{}\n][^<>{}]*?)\s*</g)) lits.add(m[1].trim());
for (const m of src.matchAll(/^\s+([A-Z][^<>{}\n=;]{2,80})$/gm)) lits.add(m[1].trim());

const en = load("en.json");
const byValue = new Map();
for (const [k, v] of Object.entries(en)) if (plain(v) && v.length > 1) (byValue.get(v) ?? byValue.set(v, []).get(v)).push(k);

const catalog = {};
// The previous catalog: a translation the website pool no longer yields (renamed key, changed English, ICU added) is kept
// (the app may still build the string at runtime or a test pins it), so a rebuild never silently drops translations.
const outFile = join(root, "src", "i18n", "catalog.json");
const prev = existsSync(outFile) ? JSON.parse(readFileSync(outFile, "utf8")) : {};
const locales = readdirSync(msgDir).filter((f) => f.endsWith(".json") && f !== "en.json").map((f) => f.replace(".json", ""));
const missing = new Set([...lits].filter((l) => /^[A-Z][a-z]/.test(l) && l.includes(" ") || /^[A-Z][a-z]+$/.test(l)));
for (const loc of locales) {
  const t = load(`${loc}.json`);
  const c = {};
  for (const [v, keys] of byValue) {
    if (!lits.has(v)) continue;
    const k = keys.find((x) => plain(t[x]) && t[x] !== v);
    if (k) { c[v] = t[k]; missing.delete(v); }
  }
  const ex = join(root, "src", "i18n", "extra", `${loc}.json`);
  for (const [v, tr] of Object.entries(prev[loc] ?? {})) if (!(v in c)) c[v] = tr;
  if (existsSync(ex)) Object.assign(c, JSON.parse(readFileSync(ex, "utf8")));
  catalog[loc] = c;
}
for (const loc of locales) for (const k of Object.keys(catalog[loc])) missing.delete(k);
writeFileSync(outFile, JSON.stringify(catalog));
console.log(`locales ${locales.length}, strings in ar ${Object.keys(catalog.ar).length}, bytes ${JSON.stringify(catalog).length}`);
if (process.argv.includes("--missing")) console.log([...missing].sort().join("\n"));
