# Self-contained Hermes TUI, compiled by the same recipe as pnpm.
{ hermesNpmLib, ... }:
hermesNpmLib.buildPnpmPackage {
  dirs = [
    "ui-tui"
    "apps/shared"
    "scripts/build/tui.mjs"
    "scripts/build/freshness.mjs"
    "scripts/build/frontend-common.mjs"
    # Vixi brand layer for the bundle (vixi/UPSTREAM-EDITS.md).
    "vixi/tui"
    "vixi/desktop"
    "vixi/brand/copy-rules.json"
    "vixi/brand/terminal.json"
  ];

  doCheck = false;

  buildPhase = ''
    runHook preBuild
    node scripts/build/tui.mjs --source "$PWD" --out "$TMPDIR/tui-product"
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out/lib/hermes-tui
    cp -r "$TMPDIR/tui-product/." $out/lib/hermes-tui/
    runHook postInstall
  '';
}
