#!/usr/bin/env node
/**
 * The Vixi CLI installers the site serves: tavix.dev/install.sh, /install.ps1 and /install.cmd (vixi/desktop/services.ts
 * VIXI_LINKS; the app's remote-machine setup and the CLI's update and repair hints point there).
 *
 * Each is upstream's installer (scripts/install.{sh,ps1,cmd}) with its logic unchanged, repointed and branded:
 *   - the source repository, release lookups and official-checkout checks name github.com/AradHajari/vixi;
 *   - upstream docs and installer URLs become tavix.dev (the app's URL rewrites);
 *   - "Hermes Agent" in what the installer prints becomes "Vixi" (box rows keep their width).
 * The sha256-pinned uv/Git mirror on upstream's asset host stays: it is a download fallback whose bytes are
 * checked against the pinned digests, not a link anyone opens.
 *
 * Writes public/install.{sh,ps1,cmd} (gitignored). Runs before `dev` and `build`. vixi/links checks the output.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { URL_RULES } from "../../desktop/brand-transform.mjs";

const site = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(site, "../..");
export const INSTALLERS = ["install.sh", "install.ps1", "install.cmd"];

const UPSTREAM_REPO = /NousResearch\/hermes-agent/g;
const UPSTREAM_REPO_LOWER = /nousresearch\/hermes-agent/g;

/** Keep a box row (`│ … │` or `| … |`) the same width after a shorter name. */
function keepWidth(before, after) {
  const box = /([│|])([^│|]*)([│|])/;
  const was = box.exec(before);
  const now = box.exec(after);
  if (!was || !now || now[2].length >= was[2].length) return after;
  return after.replace(box, (_m, left, body, right) => left + body.padEnd(was[2].length) + right);
}

/** One installer as the site serves it (scripts/install.<ext> → public/install.<ext>). */
export function brandInstaller(source, file) {
  const out = source.split("\n").map((line) => {
    let next = line.replace(UPSTREAM_REPO, "AradHajari/vixi").replace(UPSTREAM_REPO_LOWER, "aradhajari/vixi");
    for (const [pattern, to] of URL_RULES) next = next.replace(pattern, to);
    next = next
      .replace(/[☤*] Hermes Agent Installer/, "Vixi Installer")
      .replace(/\bHermes Agent\b/g, "Vixi")
      .replace(/\bAI agent by Nous Research\b/g, "AI agent by Vixi AI")
      .replace(/Run: hermes(["'])/g, "Run: vixi$1");
    return keepWidth(line, next);
  }).join("\n");
  if (/hermes-agent\.nousresearch\.com|NousResearch\/hermes-agent/i.test(out)) throw new Error(`${file}: an upstream link is left`);
  return out;
}

/** The served text of one installer, from upstream's source in scripts/. */
export function servedInstaller(name) {
  return brandInstaller(fs.readFileSync(path.join(repo, "scripts", name), "utf8"), name);
}

export function syncInstallers() {
  for (const name of INSTALLERS) fs.writeFileSync(path.join(site, "public", name), servedInstaller(name));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  syncInstallers();
  console.log(`installers: ${INSTALLERS.join(", ")}`);
}
