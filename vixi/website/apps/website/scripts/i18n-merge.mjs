#!/usr/bin/env node
/**
 * Merges translated message fragments into messages/<locale>.json, and removes retired keys from every locale.
 * Used to add a page's copy to all 23 locales in batches (docs/brand/I18N.md): write the English fragment and one
 * fragment per locale (same shape, translated), then run this and `node scripts/i18n-check.mjs`.
 *
 *   node scripts/i18n-merge.mjs <dir>                      merge <dir>/<locale>.json into messages/<locale>.json
 *   node scripts/i18n-merge.mjs <dir> --only fr,de         only these locales
 *   node scripts/i18n-merge.mjs --delete a.b,c.d           delete these dotted keys from every locale
 *
 * Objects merge key by key (new keys are appended, existing ones replaced); strings and lists are replaced whole.
 * A fragment must not contain keys that en.json lacks after the merge (the checker reports them as "extra").
 * When <dir> has en.json and a fragment for every one of the 22 other locales, the merged keys whose English fragment equals
 * en.json are stamped as translated from that English (`i18n-check.mjs --stamp`, which refuses keys still missing or
 * untranslated somewhere); a subset of locales, or English edited after the fragments were written, is not stamped.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "messages");
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const only = flag("--only")?.split(",");
const del = flag("--delete")?.split(",").filter(Boolean) ?? [];
const src = args.find((a, i) => !a.startsWith("--") && !["--only", "--delete"].includes(args[i - 1]));

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
function merge(into, from) {
  for (const [k, v] of Object.entries(from)) into[k] = isObj(v) && isObj(into[k]) ? merge(into[k], v) : v;
  return into;
}
function remove(obj, path) {
  const parts = path.split(".");
  let o = obj;
  for (const p of parts.slice(0, -1)) { if (!isObj(o[p])) return false; o = o[p]; }
  return delete o[parts.at(-1)];
}
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const write = (f, v) => writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);

const locales = readdirSync(dir).filter((f) => /^[a-z]{2}(-[A-Z]{2})?\.json$/.test(f)).map((f) => f.slice(0, -5)).filter((l) => !only || only.includes(l));
let changed = 0;
for (const l of locales) {
  const file = join(dir, `${l}.json`);
  const data = read(file);
  let touched = false;
  if (src) {
    const frag = join(src, `${l}.json`);
    if (existsSync(frag)) { merge(data, read(frag)); touched = true; }
    else console.warn(`· ${l}: no fragment in ${src}`);
  }
  for (const k of del) touched = remove(data, k) || touched;
  if (touched) { write(file, data); changed++; console.log(`✓ ${l}`); }
}
console.log(`${changed} file(s) updated.`);

if (src && !only) {
  const others = locales.filter((l) => l !== "en");
  const covered = others.filter((l) => existsSync(join(src, `${l}.json`)));
  if (covered.length < others.length) console.log(`not stamped: only ${covered.length} of ${others.length} locales in ${src}`);
  else if (!existsSync(join(src, "en.json"))) console.log(`not stamped: no en.json in ${src} (the English it was translated from is unknown)`);
  else {
    // Only keys whose English fragment is today's English: an English edit made after the fragments were written stays stale.
    const enFrag = new Map();
    const leaves = (v, p, out) => { if (isObj(v)) for (const [k, x] of Object.entries(v)) leaves(x, p ? `${p}.${k}` : k, out); else if (p) out.set(p, v); };
    leaves(read(join(src, "en.json")), "", enFrag);
    const enNow = new Map();
    leaves(read(join(dir, "en.json")), "", enNow);
    const keys = new Set();
    for (const [k, v] of enFrag) {
      if (JSON.stringify(enNow.get(k)) === JSON.stringify(v)) keys.add(k);
      else console.log(`not stamped: ${k} (en.json differs from ${src}/en.json)`);
    }
    if (!keys.size) process.exit(process.exitCode ?? 0);
    try { process.stdout.write(execFileSync(process.execPath, [join(root, "scripts/i18n-check.mjs"), "--stamp", ...keys], { encoding: "utf8" })); }
    catch (e) { process.stdout.write(e.stdout ?? ""); process.exitCode = 1; }
  }
}
