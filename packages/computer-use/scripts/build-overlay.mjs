#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const pkgRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const source = NodePath.join(pkgRoot, "native", "VixiOverlay.swift");
const assetsOut = NodePath.join(pkgRoot, "assets", "vixi-overlay");
const distDir = NodePath.join(pkgRoot, "dist");
const distOut = NodePath.join(distDir, "vixi-overlay");

if (process.platform !== "darwin") {
  process.stdout.write("vixi-overlay: skipping native Swift build on non-darwin platform\n");
  process.exit(0);
}

try {
  NodeChildProcess.execFileSync("swiftc", ["--version"], { stdio: "ignore" });
} catch {
  process.stdout.write("vixi-overlay: swiftc not found, skipping native overlay build\n");
  process.exit(0);
}

NodeFS.mkdirSync(NodePath.dirname(assetsOut), { recursive: true });
NodeChildProcess.execFileSync(
  "swiftc",
  [
    "-O",
    "-framework",
    "AppKit",
    "-framework",
    "QuartzCore",
    "-framework",
    "CoreGraphics",
    source,
    "-o",
    assetsOut,
  ],
  { stdio: "inherit" },
);
NodeFS.chmodSync(assetsOut, 0o755);

if (NodeFS.existsSync(distDir)) {
  NodeFS.copyFileSync(assetsOut, distOut);
  NodeFS.chmodSync(distOut, 0o755);
}
