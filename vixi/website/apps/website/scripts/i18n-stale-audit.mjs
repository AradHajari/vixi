#!/usr/bin/env node
/**
 * One-off audit (kept for reference): finds translations made from an older English, using git history.
 * It bootstrapped messages/_en-hashes.json (from then on the checker's `stale` rule does this job).
 *
 * For each commit C that touched messages/en.json or messages/app/en.json, every key whose English changed in C and still
 * equals today's English is stale for locale L when L's value is the same today as it was before C (nobody retranslated it)
 * and differs from the English (an identical copy is the checker's `untranslated` rule).
 *
 *   node scripts/i18n-stale-audit.mjs        prints {"key": ["de", "ja", …]} as JSON
 *
 * Git history cannot tell a translation that needs the new English from one that already fits it. After the 2026-10-29
 * catch-up (QA fix i18n-catch-up) this still prints 118 keys (472 key/locale pairs), and each one was reviewed by hand:
 * the English edit leaves the translation right as it is (typography such as ’ → ', "the X and the Y" → "the X and Y",
 * synonyms like Ordered → Booked or Publish → Ship it, "Inbox" → "Email" where the locale already said "Mail"). Those keys
 * are stamped in _en-hashes.json; from then on the checker's `stale` rule reports every English edit, so this audit is
 * not a gate and is not expected to print {}.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });

function flat(v, p = "", out = new Map()) {
  if (typeof v === "string") out.set(p, v);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) flat(x, p ? `${p}.${k}` : k, out);
  return out;
}
const show = (rev, path) => { try { return flat(JSON.parse(git("show", `${rev}:apps/website/${path}`))); } catch { return null; } };
const cache = new Map();
const at = (rev, path) => { const id = `${rev}:${path}`; if (!cache.has(id)) cache.set(id, show(rev, path)); return cache.get(id); };

const locales = readdirSync(join(root, "messages")).filter((f) => /^[a-z]{2}(-[A-Z]{2})?\.json$/.test(f) && f !== "en.json").map((f) => f.slice(0, -5));
const result = {};
for (const sub of ["messages", "messages/app"]) {
  const enPath = `${sub}/en.json`;
  const head = flat(JSON.parse(readFileSync(join(root, enPath), "utf8")));
  const headLoc = Object.fromEntries(locales.map((l) => { try { return [l, flat(JSON.parse(readFileSync(join(root, sub, `${l}.json`), "utf8")))]; } catch { return [l, new Map()]; } }));
  for (const c of git("log", "--format=%H", "--", enPath).split("\n").filter(Boolean)) {
    const before = at(`${c}^`, enPath);
    if (!before) continue;
    const after = at(c, enPath);
    if (!after) continue;
    const changed = [...after].filter(([k, v]) => before.has(k) && before.get(k) !== v && head.get(k) === v).map(([k]) => k);
    if (!changed.length) continue;
    for (const l of locales) {
      const old = at(`${c}^`, `${sub}/${l}.json`);
      if (!old) continue;
      for (const k of changed) {
        const now = headLoc[l].get(k);
        if (now !== undefined && now === old.get(k) && now !== head.get(k)) (result[k] ??= new Set()).add(l);
      }
    }
  }
}
process.stdout.write(`${JSON.stringify(Object.fromEntries(Object.entries(result).sort().map(([k, v]) => [k, [...v].sort()])), null, 1)}\n`);
