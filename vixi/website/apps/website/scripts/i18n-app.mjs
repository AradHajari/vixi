#!/usr/bin/env node
/**
 * Tooling for the app dictionary (messages/app/<locale>.json: everything under the `app.*` namespace).
 *
 *   node scripts/i18n-app.mjs merge [locale...]   folds messages/app/_parts/<locale>/<name>.json into messages/app/<locale>.json.
 *                                                 A part file `chat.composer.json` is the subtree at app.chat.composer; `chat.json` at app.chat.
 *                                                 Keys are replaced wholesale per part (the part is the source of truth for that subtree).
 *                                                 A part this run merged that all 22 non-English locales have, and whose _parts/en copy equals
 *                                                 en.json, is stamped as translated from that English (i18n-check.mjs --stamp app.<part>);
 *                                                 otherwise it stays unstamped/stale.
 *   node scripts/i18n-app.mjs usage [file...]     static check: every t("literal.key") bound by useT("ns") / x.sub("ns") in the given files
 *                                                 (default: all of packages/ui/src) exists in the English dictionary.
 *                                                 Unmerged _parts/en files add keys on top of en.json (they never hide merged ones);
 *                                                 a name rebound to something else (const { t } = usePlanCopy(), a `t: ReturnType<typeof
 *                                                 useT>` parameter) is not checked until the next useT; calls inside comments are skipped.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const appDir = join(root, "messages/app");
const [cmd, ...rest] = process.argv.slice(2);
const read = (f) => JSON.parse(readFileSync(f, "utf8"));

function setPath(obj, path, value) {
  let cur = obj;
  for (const p of path.slice(0, -1)) cur = cur[p] = cur[p] && typeof cur[p] === "object" ? cur[p] : {};
  cur[path.at(-1)] = value;
}

if (cmd === "merge") {
  const partsRoot = join(appDir, "_parts");
  const partsOf = (l) => (existsSync(join(partsRoot, l)) ? readdirSync(join(partsRoot, l)).filter((x) => x.endsWith(".json")).sort() : []);
  // English first, so the stamp below hashes the English the parts were translated from.
  const locales = (rest.length ? rest : existsSync(partsRoot) ? readdirSync(partsRoot) : []).sort((a, b) => (a === "en" ? -1 : b === "en" ? 1 : 0));
  const merged = new Set(); // part names folded in by this run
  for (const locale of locales) {
    const file = join(appDir, `${locale}.json`);
    const data = existsSync(file) ? read(file) : { app: {} };
    data.app ??= {};
    if (!partsOf(locale).length) continue;
    for (const f of partsOf(locale)) { setPath(data.app, f.slice(0, -5).split("."), read(join(partsRoot, locale, f))); merged.add(f); }
    writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
    console.log(`${locale}: merged ${partsOf(locale).length} part(s) into messages/app/${locale}.json`);
  }
  // Stamp a part this run merged only when every non-English locale has it and the English part is exactly the English
  // in en.json (stamping means "every locale is translated from this English"; an English edit made after the parts
  // were written must stay stale, not be marked fresh).
  const all = readdirSync(appDir).filter((f) => /^[a-z]{2}(-[A-Z]{2})?\.json$/.test(f) && f !== "en.json").map((f) => f.slice(0, -5));
  const en = read(join(appDir, "en.json")).app ?? {};
  const at = (obj, path) => path.reduce((c, p) => (c && typeof c === "object" ? c[p] : undefined), obj);
  const full = [];
  for (const p of [...merged].sort()) {
    const have = all.filter((l) => partsOf(l).includes(p)).length;
    const enPart = existsSync(join(partsRoot, "en", p)) ? read(join(partsRoot, "en", p)) : undefined;
    if (have < all.length) console.log(`not stamped: ${p} (only ${have} of ${all.length} locales)`);
    else if (enPart === undefined) console.log(`not stamped: ${p} (no _parts/en/${p}: the English it was translated from is unknown)`);
    else if (JSON.stringify(enPart) !== JSON.stringify(at(en, p.slice(0, -5).split(".")))) console.log(`not stamped: ${p} (en.json differs from _parts/en/${p}; merge en or retranslate)`);
    else full.push(p);
  }
  if (full.length) {
    try { process.stdout.write(execFileSync(process.execPath, [join(root, "scripts/i18n-check.mjs"), "--stamp", ...full.map((p) => `app.${p.slice(0, -5)}`)], { encoding: "utf8" })); }
    catch (e) { process.stdout.write(e.stdout ?? ""); process.exitCode = 1; }
  }
} else if (cmd === "usage") {
  const en = { ...read(join(root, "messages/en.json")), ...read(join(appDir, "en.json")) };
  const pdir = join(appDir, "_parts/en"); // unmerged parts count too
  // A part is merged wholesale by `merge`, but for this check it only adds keys: a part left behind after its merge (older,
  // smaller) must not hide keys en.json gained since (QA item 57: app.usage.allowance.*, app.chat.swarm.teamUpdate, …).
  const fill = (into, from) => { for (const [k, v] of Object.entries(from)) { if (v && typeof v === "object" && into[k] && typeof into[k] === "object") fill(into[k], v); else if (!(k in into)) into[k] = v; } };
  if (existsSync(pdir)) {
    en.app = JSON.parse(JSON.stringify(en.app ?? {}));
    for (const f of readdirSync(pdir).filter((x) => x.endsWith(".json"))) { const part = {}; setPath(part, f.slice(0, -5).split("."), read(join(pdir, f))); fill(en.app, part); }
  }
  const has = (path) => { let c = en; for (const p of path.split(".")) { if (c == null || typeof c !== "object") return false; c = c[p]; } return c !== undefined; };
  const files = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) { if (f !== "node_modules") walk(p); } else if (/\.tsx?$/.test(f) && !/\.test\./.test(f)) files.push(p); } };
  if (rest.length) files.push(...rest); else walk(join(root, "../../packages/ui/src"));
  let bad = 0;
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    const binds = []; // { v, n, at }: the latest binding of a variable before a call decides its namespace
    for (const m of src.matchAll(/\b(\w+)\s*=\s*useT\(\s*"([^"]*)"\s*\)(?:\.sub\(\s*"([^"]*)"\s*\))?/g)) binds.push({ v: m[1], n: [m[2], m[3]].filter(Boolean).join("."), at: m.index });
    const subs = [...src.matchAll(/\b(\w+)\s*=\s*(\w+)\.sub\(\s*"([^"]*)"\s*\)/g)];
    for (const m of subs) { const p = binds.filter((b) => b.v === m[2] && b.at < m.index).at(-1); if (p && p.n !== null) binds.push({ v: m[1], n: [p.n, m[3]].filter(Boolean).join("."), at: m.index }); }
    // The same name bound to something else (n: null): its calls belong to a namespace this check can't see.
    for (const m of src.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=(?!\s*(?:useT\(|\w+\.sub\())/g)) binds.push({ v: m[1], n: null, at: m.index });
    for (const m of src.matchAll(/\b(?:const|let|var)\s*\{([^}=]*)\}\s*=/g)) for (const id of m[1].split(",")) { const v = id.split(":").at(-1).trim(); if (/^\w+$/.test(v)) binds.push({ v, n: null, at: m.index }); }
    for (const m of src.matchAll(/[(,]\s*(\w+)\s*:\s*ReturnType<typeof useT>/g)) binds.push({ v: m[1], n: null, at: m.index });
    binds.sort((x, y) => x.at - y.at);
    const vars = [...new Set(binds.map((b) => b.v))];
    for (const v of vars) {
      const re = new RegExp(`(?<![\\w.])${v}(?:\\.rich|\\.raw|\\.has)?\\(\\s*"([^"\`]+)"`, "g");
      for (const m of src.matchAll(re)) {
        const b = binds.filter((x) => x.v === v && x.at < m.index).at(-1);
        if (!b || b.n === null) continue;
        const lineStart = src.lastIndexOf("\n", m.index) + 1;
        const pre = src.slice(lineStart, m.index);
        if (/^\s*\*(?!\/)|(^|[^:])\/\//.test(pre) || pre.lastIndexOf("/*") > pre.lastIndexOf("*/")) continue; // in a comment
        const key = b.n ? `${b.n}.${m[1]}` : m[1];
        if (!has(key)) { bad++; const line = src.slice(0, m.index).split("\n").length; console.log(`${f.replace(root + "/", "")}:${line}  missing ${key}`); }
      }
    }
  }
  console.log(bad ? `\n${bad} missing key(s)` : "All literal keys exist.");
  process.exitCode = bad ? 1 : 0;
} else {
  console.error("usage: i18n-app.mjs merge [locale…] | usage [file…]");
  process.exitCode = 2;
}
