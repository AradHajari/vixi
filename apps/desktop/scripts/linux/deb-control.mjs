#!/usr/bin/env node
// Moves packages from Depends to Recommends in a Debian control file, in place (QA-002: the tray library is optional; Tauri
// always writes it as a hard dependency when the tray is compiled in). Run inside the Linux build (Dockerfile) on an unpacked .deb:
//   node deb-control.mjs <DEBIAN/control> <package> [<package>…]
// Exported for the unit test (src/release.test.ts).
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const splitList = (v) => v.split(",").map((s) => s.trim()).filter(Boolean);
const name = (dep) => dep.split(/[\s(:]/)[0];

/** `control` text with each of `pkgs` (any version constraint) taken out of Depends and added once to Recommends. */
export function moveToRecommends(control, pkgs) {
  const lines = control.replace(/\n+$/, "").split("\n");
  // Fields may continue on lines starting with a space; join them so each field is one entry.
  const fields = [];
  for (const l of lines) {
    if (/^\s/.test(l) && fields.length) fields[fields.length - 1] += "\n" + l;
    else fields.push(l);
  }
  const get = (k) => fields.findIndex((f) => f.toLowerCase().startsWith(k.toLowerCase() + ":"));
  const value = (i) => fields[i].slice(fields[i].indexOf(":") + 1).replace(/\n\s*/g, " ").trim();
  const di = get("Depends");
  if (di < 0) return control;
  const deps = splitList(value(di));
  const moved = deps.filter((d) => pkgs.includes(name(d)));
  if (!moved.length) return control;
  const kept = deps.filter((d) => !pkgs.includes(name(d)));
  const ri = get("Recommends");
  const recs = ri >= 0 ? splitList(value(ri)) : [];
  for (const m of moved) if (!recs.some((r) => name(r) === name(m))) recs.push(m);
  const out = [...fields];
  out[di] = kept.length ? `Depends: ${kept.join(", ")}` : null;
  if (ri >= 0) out[ri] = `Recommends: ${recs.join(", ")}`;
  else out.splice(di + 1, 0, `Recommends: ${recs.join(", ")}`);
  return out.filter((f) => f !== null).join("\n") + "\n";
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, ...pkgs] = process.argv.slice(2);
  if (!file || !pkgs.length) { console.error("usage: deb-control.mjs <control> <package>…"); process.exit(2); }
  writeFileSync(file, moveToRecommends(readFileSync(file, "utf8"), pkgs));
}
