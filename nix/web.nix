# Dashboard compilation consumes prepared icons; no npm lifecycle preparation.
{ hermesNpmLib, generatedIcons, ... }:
hermesNpmLib.buildPnpmPackage {
  dirs = [
    "web"
    "apps/shared"
    "scripts/build/web.mjs"
    "scripts/build/freshness.mjs"
    "scripts/build/frontend-common.mjs"
    # Vixi brand layer for the dashboard (vixi/UPSTREAM-EDITS.md).
    "vixi/web"
    "vixi/desktop"
    "vixi/brand"
  ];

  doCheck = false;

  buildPhase = ''
    runHook preBuild
    node scripts/build/web.mjs --source "$PWD" --icons ${generatedIcons} --out "$TMPDIR/web-product"
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out
    cp -r "$TMPDIR/web-product/." $out/
    runHook postInstall
  '';
}
