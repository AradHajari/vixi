#!/usr/bin/env node
/**
 * Compares every messages/<locale>.json (+ messages/app/<locale>.json) with English and reports, per locale:
 *   missing keys, extra keys, type mismatches (string vs list vs object), placeholder/tag mismatches
 *   ({name}, {count, plural, …}, <link>…</link>), brand terms that disappeared (messages/_glossary.json doNotTranslate, minus its notBrand keys),
 *   untranslated strings (English copied into a non-Latin-script locale, minus messages/_same-as-en.json), and how many
 *   strings are identical to English (info only).
 * Per English key (once, not per locale), against messages/_en-hashes.json (sha1 of the English each translation was made from):
 *   unstamped (new English not yet translated everywhere) and stale (the English changed after it was translated).
 *
 *   node scripts/i18n-check.mjs                     human report; exit 1 on errors
 *   node scripts/i18n-check.mjs --json              machine-readable report (used by lib/i18n/i18n-check.test.ts)
 *   node scripts/i18n-check.mjs fr de               only these locales
 *   node scripts/i18n-check.mjs --report-latin      also list Latin-locale strings identical to English with 2+ words (for a human pass; --latin-min-words=N changes the 2)
 *   node scripts/i18n-check.mjs --stamp <prefix…>   record the current English of the keys under these prefixes as translated
 *   node scripts/i18n-check.mjs --stamp --all       same for every key (also prunes hashes of deleted keys)
 *
 * --stamp refuses a key that is missing or untranslated in any locale: stamping means "every locale is translated from this English".
 * scripts/i18n-merge.mjs and scripts/i18n-app.mjs merge stamp what they merged when all 22 locales were covered.
 * I18N_MESSAGES_DIR overrides messages/ (tests); the locales are then the <locale>.json files found there.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = process.env.I18N_MESSAGES_DIR ?? join(root, "messages");
const args = process.argv.slice(2);
const asJson = args.includes("--json");
const stamp = args.includes("--stamp");
const stampAll = args.includes("--all");
const reportLatin = args.includes("--report-latin");
const LATIN_MIN_WORDS = Number(args.find((a) => a.startsWith("--latin-min-words="))?.split("=")[1] ?? 2);
const positional = args.filter((a) => !a.startsWith("--"));
const only = stamp ? [] : positional;
const stampPrefixes = stamp ? positional : [];

const config = readFileSync(join(root, "../../packages/ui/src/lib/i18n/config.ts"), "utf8");
const CONFIG_LOCALES = [...(/export const LOCALES = \[([\s\S]*?)\]/.exec(config)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
if (!CONFIG_LOCALES.includes("en")) throw new Error("Could not read LOCALES from lib/i18n/config.ts");
/** Locale → script, from LOCALE_INFO in config.ts. */
const SCRIPT = Object.fromEntries([...config.matchAll(/^\s*"?([a-z]{2}(?:-[A-Z]{2})?)"?:\s*\{[^}]*\bscript:\s*"([a-z]+)"/gm)].map((m) => [m[1], m[2]]));
const LOCALES = process.env.I18N_MESSAGES_DIR
  ? readdirSync(dir).filter((f) => /^[a-z]{2}(-[A-Z]{2})?\.json$/.test(f)).map((f) => f.slice(0, -5))
  : CONFIG_LOCALES;
export const NON_LATIN = Object.keys(SCRIPT).filter((l) => SCRIPT[l] !== "latin");

const readJson = (f, fallback) => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : fallback);
const glossary = readJson(join(dir, "_glossary.json"), { doNotTranslate: [] });
const BRAND = glossary.doNotTranslate ?? [];
/** Keys where a brand term is an ordinary word ("Teams and issues" in Linear), so its translation is not a brand warning. */
const NOT_BRAND = Object.fromEntries(Object.entries(glossary.notBrand ?? {}).filter(([k]) => !k.startsWith("_")));
const NAMES = Object.values(glossary.localizedNames ?? {}).map((n) => (n && typeof n === "object" ? n.en : null)).filter(Boolean);
/** Proper names stripped before looking for English words, longest first so "Vixi AI for Work" goes before "Vixi". */
const INVARIANT = [...new Set([...BRAND, ...NAMES])].sort((a, b) => b.length - a.length);
const allowFile = join(dir, "_same-as-en.json");
const ALLOW = Object.entries(readJson(allowFile, { keys: {} }).keys ?? {});
const hashFile = join(dir, "_en-hashes.json");
const hashDoc = readJson(hashFile, { _about: "sha1(English).slice(0, 8) of each key's English when every locale was last translated from it. Written by `i18n-check.mjs --stamp` and the merge scripts; never edit by hand.", hashes: {} });

/** Flattens to { "a.b.0.c": value } with leaf kinds. */
function flatten(v, prefix = "", out = new Map()) {
  if (typeof v === "string") out.set(prefix, { kind: "string", value: v });
  else if (Array.isArray(v)) { out.set(prefix, { kind: "list", length: v.length }); v.forEach((x, i) => flatten(x, prefix ? `${prefix}.${i}` : String(i), out)); }
  else if (v && typeof v === "object") { if (prefix) out.set(prefix, { kind: "object" }); for (const [k, x] of Object.entries(v)) flatten(x, prefix ? `${prefix}.${k}` : k, out); }
  else out.set(prefix, { kind: typeof v, value: v });
  return out;
}

/**
 * Walks an ICU-subset message (same grammar as lib/i18n/format.ts). Returns the argument names and the literal text
 * (text outside arguments plus the bodies of plural/select branches, without the arguments themselves).
 */
function parse(msg) {
  const names = new Set();
  let text = "";
  let i = 0;
  const readUntil = (re) => { let r = ""; while (i < msg.length && !re.test(msg[i])) r += msg[i++]; return r.trim(); };
  const body = (depth) => {
    while (i < msg.length) {
      const c = msg[i];
      if (c === "}" && depth > 0) return;
      // A plain argument reads like a value ("{ms} ms" → "0 ms"), so a unit after it is stripped like one after a number.
      if (c === "{") { i++; const plain = arg(); text += plain ? "0 " : " "; continue; }
      text += c;
      i++;
    }
  };
  const arg = () => {
    const name = readUntil(/[,}]/);
    if (name) names.add(`{${name}}`);
    if (msg[i] === "}") { i++; return true; }
    i++;
    const type = readUntil(/[,}]/);
    if (msg[i] === "}") { i++; return true; }
    i++;
    if (type !== "plural" && type !== "select" && type !== "selectordinal") { let d = 1; while (i < msg.length && d) { if (msg[i] === "{") d++; else if (msg[i] === "}") d--; i++; } return true; }
    for (;;) {
      while (i < msg.length && /\s/.test(msg[i])) i++;
      if (i >= msg.length) return;
      if (msg[i] === "}") { i++; return; }
      readUntil(/[\s{]/);
      while (i < msg.length && msg[i] !== "{") i++;
      i++;
      body(1);
      text += " ";
      i++;
    }
    return false;
  };
  body(0);
  return { names, text };
}

/** Argument names and rich-text tags in an ICU-subset message. */
export function tokens(msg) {
  const out = parse(msg).names;
  for (const m of msg.matchAll(/<\/?([a-zA-Z][\w-]*)\s*\/?>/g)) out.add(`<${m[1]}>`);
  return [...out].sort();
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const INVARIANT_RE = INVARIANT.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${INVARIANT.map(esc).join("|")})(?![\\p{L}\\p{N}])`, "gu") : null;

/** The text of a message minus everything that is the same in every language: arguments, tags, URLs, emails, code, file names, product names. */
export function stripInvariant(s) {
  let t = parse(s).text;
  t = t.replace(/<\/?[a-zA-Z][\w-]*\s*\/?>/g, " ");
  t = t.replace(/`[^`]*`/g, " ");
  t = t.replace(/\b[\w.+-]+@[\w-]+(\.[\w-]+)+\b/g, " ");
  t = t.replace(/\bhttps?:\/\/\S+/g, " ");
  t = t.replace(/\b[\w-]+(\.[\w-]+)*\.(dev|com|ai|io|org|net|app|co)\b(\/\S*)?/g, " ");
  t = t.replace(/\b[\w-]+\.(pdf|xlsx|csv|json|png|jpg|txt|deb|AppImage|exe|dmg|md|zip)\b/g, " ");
  if (INVARIANT_RE) t = t.replace(INVARIANT_RE, " ");
  // Units after a number (512 px, 40 ms, 2 lb) and all-caps acronyms (PDF, SSO, HIPAA, OK) read the same in every locale.
  t = t.replace(/(\d)\s*(px|pt|ms|KB|MB|GB|TB|kg|lb|km|mi|GHz)\b/g, "$1 ");
  t = t.replace(/(?<![\p{L}])[A-Z]{2,6}(?![\p{L}])/gu, " ");
  return t.replace(/[\p{N}\p{P}\p{S}]+/gu, " ").replace(/\s+/g, " ").trim();
}

/** True when what is left of a message after stripInvariant still has an English word (2+ Latin letters). */
export const hasLatinWords = (s) => /[A-Za-z]{2,}/.test(stripInvariant(s));

/** "a.*.b" → one segment, "a.**" → any depth. */
const globRe = (g) => new RegExp(`^${g.split(".").map((p) => (p === "**" ? "[^]*" : p === "*" ? "[^.]+" : esc(p))).join("\\.")}$`);
const ALLOW_RULES = ALLOW.map(([glob, v]) => ({ glob, re: globRe(glob), locales: v?.locales ?? "*", used: 0 }));
const allowed = (key, locale) => {
  let ok = false;
  for (const r of ALLOW_RULES) if (r.re.test(key) && (r.locales === "*" || r.locales.includes(locale))) { r.used++; ok = true; }
  return ok;
};

export const hashOf = (s) => createHash("sha1").update(s).digest("hex").slice(0, 8);

function load(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch (e) { return { __error: String(e.message ?? e) }; }
}

const en = load(join(dir, "en.json"));
if (en.__error) { console.error(`messages/en.json: ${en.__error}`); process.exit(1); }
// The app dictionary (messages/app/<locale>.json, the `app.*` namespace) is checked together with the site's.
const appDir = join(dir, "app");
const loadBoth = (locale) => {
  const a = load(join(dir, `${locale}.json`));
  const f = join(appDir, `${locale}.json`);
  if (!existsSync(f) || a.__error) return a;
  const b = load(f);
  return b.__error ? b : { ...a, ...b };
};
const base = flatten(loadBoth("en"));
const baseStrings = [...base].filter(([, v]) => v.kind === "string");

const report = { keys: baseStrings.length, locales: {}, stale: [], unstamped: [], orphans: [], allowStale: [] };
let errors = 0;
/** key → locales where it is missing or untranslated (blocks --stamp). */
const blocked = new Map();
const block = (k, l) => { if (!blocked.has(k)) blocked.set(k, []); blocked.get(k).push(l); };

for (const locale of LOCALES.filter((l) => l !== "en" && (stamp || !only.length || only.includes(l)))) {
  const file = join(dir, `${locale}.json`);
  const r = { missing: [], extra: [], type: [], placeholders: [], brand: [], untranslated: [], identical: 0, latin: [], error: null };
  report.locales[locale] = r;
  if (!existsSync(file)) { r.error = "file missing"; errors++; continue; }
  const data = loadBoth(locale);
  if (data.__error) { r.error = data.__error; errors++; continue; }
  const nonLatin = SCRIPT[locale] !== undefined && SCRIPT[locale] !== "latin";
  const loc = flatten(data);
  for (const [k, v] of base) {
    const o = loc.get(k);
    if (!o) { if (v.kind === "string") { r.missing.push(k); block(k, locale); } continue; }
    if (o.kind !== v.kind) { r.type.push(`${k} (${v.kind} → ${o.kind})`); continue; }
    if (v.kind === "list" && o.length !== v.length) r.type.push(`${k} (list of ${v.length} → ${o.length})`);
    if (v.kind !== "string") continue;
    if (o.value === v.value) {
      r.identical++;
      if (!hasLatinWords(v.value)) continue;
      if (nonLatin) { if (!allowed(k, locale)) { r.untranslated.push(k); block(k, locale); } }
      else if (reportLatin && stripInvariant(v.value).split(" ").filter((w) => /[A-Za-z]{2,}/.test(w)).length >= LATIN_MIN_WORDS) r.latin.push(k);
      continue;
    }
    const a = tokens(v.value).join(" "), b = tokens(o.value).join(" ");
    if (a !== b) r.placeholders.push(`${k}: en [${a}] vs ${locale} [${b}]`);
    for (const term of BRAND) if (v.value.includes(term) && !o.value.includes(term) && !NOT_BRAND[k]?.includes(term)) r.brand.push(`${k}: "${term}"`);
  }
  for (const [k, o] of loc) if (!base.has(k) && o.kind === "string") r.extra.push(k);
  errors += r.missing.length + r.extra.length + r.type.length + r.placeholders.length + r.untranslated.length;
}

// Allow-list entries that no longer match anything that would be reported.
for (const r of ALLOW_RULES) if (!r.used && !only.length) report.allowStale.push(r.glob);

// Stale/unstamped: one verdict per English key.
const hashes = hashDoc.hashes ?? {};
const enValues = new Map(baseStrings.map(([k, v]) => [k, v.value]));
for (const [k, value] of enValues) {
  const h = hashes[k];
  if (!h) report.unstamped.push(k);
  else if (h !== hashOf(value)) report.stale.push(`${k}: ${JSON.stringify(value.length > 140 ? `${value.slice(0, 140)}…` : value)}`);
}
for (const k of Object.keys(hashes)) if (!enValues.has(k)) report.orphans.push(k);

if (stamp) {
  if (!stampAll && !stampPrefixes.length) { console.error("usage: i18n-check.mjs --stamp <key-prefix…> | --stamp --all"); process.exit(2); }
  const under = (k) => stampAll || stampPrefixes.some((p) => k === p || k.startsWith(`${p}.`));
  const refused = [];
  let n = 0;
  for (const [k, value] of enValues) {
    if (!under(k)) continue;
    if (blocked.has(k)) { refused.push(`${k} (${blocked.get(k).join(", ")})`); continue; }
    const h = hashOf(value);
    if (hashes[k] !== h) { hashes[k] = h; n++; }
  }
  let pruned = 0;
  for (const k of report.orphans) if (under(k)) { delete hashes[k]; pruned++; }
  const sorted = Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  writeFileSync(hashFile, `${JSON.stringify({ _about: hashDoc._about, hashes: sorted }, null, 1)}\n`);
  console.log(`stamped ${n} key(s)${pruned ? `, pruned ${pruned}` : ""}.`);
  if (refused.length) {
    console.log(`refused ${refused.length} key(s) that are missing or untranslated somewhere:`);
    for (const x of refused.slice(0, 40)) console.log(`    ${x}`);
    if (refused.length > 40) console.log(`    … ${refused.length - 40} more`);
  }
  process.exit(refused.length ? 1 : 0);
}

errors += report.stale.length + report.unstamped.length;

if (asJson) {
  process.stdout.write(`${JSON.stringify({ ...report, errors }, null, 2)}\n`);
} else {
  console.log(`messages/en.json: ${report.keys} strings`);
  const show = (label, list, max = 12) => { for (const x of list.slice(0, max)) console.log(`    ${label} ${x}`); if (list.length > max) console.log(`    … ${list.length - max} more`); };
  for (const [locale, r] of Object.entries(report.locales)) {
    if (r.error) { console.log(`✗ ${locale}: ${r.error}`); continue; }
    const bad = r.missing.length + r.extra.length + r.type.length + r.placeholders.length + r.untranslated.length;
    const pct = Math.round((1 - r.identical / Math.max(1, report.keys)) * 100);
    console.log(`${bad ? "✗" : "✓"} ${locale.padEnd(6)} ${String(pct).padStart(3)}% translated · ${r.missing.length} missing · ${r.extra.length} extra · ${r.type.length} type · ${r.placeholders.length} placeholder · ${r.untranslated.length} untranslated · ${r.brand.length} brand warnings`);
    show("missing", r.missing); show("extra", r.extra); show("type", r.type); show("placeholder", r.placeholders); show("untranslated", r.untranslated); show("brand", r.brand);
    if (reportLatin) show("same-as-en", r.latin, Infinity);
  }
  if (report.stale.length) { console.log(`✗ ${report.stale.length} stale (English changed after translation; retranslate every locale, then merge or --stamp):`); show("stale", report.stale, 40); }
  if (report.unstamped.length) { console.log(`✗ ${report.unstamped.length} unstamped (new English not yet translated in every locale):`); show("unstamped", report.unstamped, 40); }
  if (report.orphans.length) console.log(`· ${report.orphans.length} hash(es) for deleted keys (pruned by --stamp --all)`);
  if (report.allowStale.length) { console.log(`· ${report.allowStale.length} _same-as-en.json entr(ies) match nothing to allow:`); show("allow", report.allowStale); }
  console.log(errors ? `\n${errors} error(s)` : "\nNo errors.");
}
process.exitCode = errors ? 1 : 0;
