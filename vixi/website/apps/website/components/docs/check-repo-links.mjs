#!/usr/bin/env node
// Checks that every file and folder the site links to in the public repo is in an export of it.
//   scripts/public-export.sh <commit> <new empty folder>
//   node apps/website/components/docs/check-repo-links.mjs <that folder>
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const out = process.argv[2];
if (!out || !statSync(out, { throwIfNoEntry: false })?.isDirectory()) {
  console.error("usage: check-repo-links.mjs <public export folder>");
  process.exit(2);
}
const site = join(dirname(fileURLToPath(import.meta.url)), "../..");
const bad = [];
let checked = 0;
const check = (path, kind, where) => {
  checked++;
  const st = statSync(join(out, path), { throwIfNoEntry: false });
  const ok = kind === "repoDir" ? st?.isDirectory() : st?.isFile();
  console.log(`${ok ? "ok     " : "MISSING"} ${path} (${where})`);
  if (!ok) bad.push(path);
};

for (const root of ["app", "components"]) {
  for (const name of readdirSync(join(site, root), { recursive: true })) {
    if (!/\.tsx?$/.test(name)) continue;
    const file = join(site, root, name);
    const text = readFileSync(file, "utf8");
    const where = relative(site, file);
    for (const [call, kind, , path] of text.matchAll(/\b(repoFile|repoDir)\(\s*(?:(["'`])([^"'`$]+)\2\s*\))?/g)) {
      if (path) check(path, kind, where);
      else bad.push(`${where}: ${call} needs a plain string, so it can be checked`);
    }
    // Links that skip the helpers can't be checked. constants.ts defines the helpers.
    if (where !== join("components", "docs", "constants.ts") && /AradHajari\/vixi\/(?:blob|tree|raw)\/|\$\{REPO_URL\}\/(?:blob|tree|raw)\//.test(text)) {
      bad.push(`${where}: use repoFile or repoDir for links into the repo`);
    }
  }
}
check("deploy/install.sh", "repoFile", "INSTALL_COMMAND");

console.log(`checked ${checked} paths, ${bad.length} problems`);
for (const b of bad) console.error(`problem: ${b}`);
process.exit(bad.length || checked < 2 ? 1 : 0);
