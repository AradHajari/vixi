#!/usr/bin/env node
/**
 * The Vixi CLI installers the site serves: tavix.dev/install.sh, /install.ps1 and /install.cmd (vixi/desktop/services.ts
 * VIXI_LINKS; the app's remote-machine setup and the CLI's update and repair hints point there).
 *
 * Each is upstream's installer (scripts/install.{sh,ps1,cmd}) with its logic unchanged, repointed and branded:
 *   - the source repository, release lookups and official-checkout checks name github.com/AradHajari/vixi;
 *   - upstream docs and installer URLs become tavix.dev (the app's URL rewrites);
 *   - "Hermes Agent" in what the installer prints becomes "Vixi" (box rows keep their width), and every string an
 *     output call prints (`log`, `fail`, `Write-Ok`, …) names Vixi and the `vixi` command, never Hermes or `hermes`
 *     (tests/vixi_brand/test_cli_visible_copy.py runs the served copy);
 *   - the desktop app `-IncludeDesktop` builds and links is the checkout's own build, `Vixi Dev.exe` / `Vixi Dev.lnk`.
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

// The desktop app a checkout builds (`--include-desktop`): apps/desktop/product-identity.cjs's default variant,
// "<pascal> Dev" (vixi/desktop/identity.test.mjs pins it to the brand tokens; vixi/backend/desktop_names.py is the
// Python side). Upstream's install.ps1 probes `Hermes.exe` and names its shortcuts `Hermes.lnk`, which a Vixi build
// never writes.
const tokens = JSON.parse(fs.readFileSync(path.join(repo, "vixi/brand/tokens.json"), "utf8"));
export const DESKTOP_SOURCE_BUILD = `${tokens.identity.pascal} Dev`;
const DESKTOP_FILES = /\bHermes\.(exe|lnk)\b/g;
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

// A call that prints its quoted arguments: the installers' output helpers (install.sh `log`/`fail`/`run_logged`…,
// install.ps1 `Log`/`Write-Ok`/`Fail`/`Invoke-Logged`…) and the shells' own. Only those strings are copy; the rest of
// a line is code (`"$INSTALL_DIR/.hermes/bin/hermes" setup`, `hermes_cli/…`, `HERMES_HOME`) and is never touched.
const OUTPUT_CALL =
  /(?:^|[\s;&|(){])(?:echo|printf|log|log_success|log_warn|log_error|fail|run_logged|Log|Write-Ok|Write-Warn|Write-Err|Write-Host|Write-Verbose|Fail|Invoke-Logged|\[Console\]::Error\.WriteLine\()\s*(?=["'])/;
const QUOTED = /"(?:[^"\\`]|[\\`].)*"|'[^']*'/g;

/** Printed text: the product name, the `hermes` command (now `vixi`; `hermes` stays an alias, never advertised) and
 * the `[hermes]` line tag. Names that only look alike stay: `--hermes-home`, `hermes-install-autostash-…`,
 * `.hermes`, `Hermes.exe`, `$HERMES_HOME`. */
function brandPrinted(text) {
  return text
    .replace(/\[hermes\](?= )/g, "[vixi]")
    .replace(/(?<![\w/.$\\-])hermes(?![\w-])/g, "vixi")
    .replace(/(?<![\w/.$\\-])Hermes(?![\w-]|\.\w)/g, "Vixi");
}

function brandOutputCalls(line) {
  const call = OUTPUT_CALL.exec(line);
  if (!call) return line;
  const start = call.index + call[0].length;
  return line.slice(0, start) + line.slice(start).replace(QUOTED, brandPrinted);
}

/** Vixi's own home (vixi/CONTRACT.md "Local homes"): the served installers install into ~/.vixi
 * (%LOCALAPPDATA%\\vixi), with VIXI_HOME as the override, never a Hermes install's ~/.hermes. An inherited
 * HERMES_HOME belongs to that Hermes install and is ignored; `--hermes-home` stays the explicit choice. Each
 * line must match exactly, so an upstream change to these defaults fails the build instead of slipping through. */
const HOME_RULES = {
  "install.sh": [
    ['HERMES_HOME="${HERMES_HOME:-$HOME/.hermes}"', 'HERMES_HOME="${VIXI_HOME:-$HOME/.vixi}"'],
  ],
  "install.ps1": [
    ['$(if ($env:HERMES_HOME) { $env:HERMES_HOME } else { "$env:LOCALAPPDATA\\hermes" })',
     '$(if ($env:VIXI_HOME) { $env:VIXI_HOME } else { "$env:LOCALAPPDATA\\vixi" })'],
    ['$(if ($env:HERMES_HOME) { "$env:HERMES_HOME\\hermes-agent" } else { "$env:LOCALAPPDATA\\hermes\\hermes-agent" })',
     '$(if ($env:VIXI_HOME) { "$env:VIXI_HOME\\hermes-agent" } else { "$env:LOCALAPPDATA\\vixi\\hermes-agent" })'],
    ['if ($env:HERMES_HOME) { $env:HERMES_HOME } else { "$env:LOCALAPPDATA\\hermes" }',
     'if ($env:VIXI_HOME) { $env:VIXI_HOME } else { "$env:LOCALAPPDATA\\vixi" }'],
  ],
};

function vixiHome(source, file) {
  let out = source;
  for (const [from, to] of HOME_RULES[file] || []) {
    if (!out.includes(from)) throw new Error(`${file}: the home default changed upstream: ${from}`);
    out = out.split(from).join(to);
  }
  return out;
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
    next = next.replace(DESKTOP_FILES, (_m, ext) => `${DESKTOP_SOURCE_BUILD}.${ext}`);
    return keepWidth(line, brandOutputCalls(next));
  }).join("\n");
  if (/hermes-agent\.nousresearch\.com|NousResearch\/hermes-agent/i.test(out)) throw new Error(`${file}: an upstream link is left`);
  return out;
}

/** The served text of one installer, from upstream's source in scripts/. */
export function servedInstaller(name) {
  return brandInstaller(vixiHome(fs.readFileSync(path.join(repo, "scripts", name), "utf8"), name), name);
}

export function syncInstallers() {
  for (const name of INSTALLERS) fs.writeFileSync(path.join(site, "public", name), servedInstaller(name));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  syncInstallers();
  console.log(`installers: ${INSTALLERS.join(", ")}`);
}
