// Rules-of-hooks gate as a Vite plugin (eslint.config.mjs via scripts/hooks-lint.sh): a build of a client that ships the
// shared UI lints its own sources plus @vixi/ui before bundling, so no build script or OTA publish can skip it. Used by
// apps/mobile-cap (every Capacitor bundle: release-build.sh, publish-bundle.mjs, ios-sim.sh, android-debug.sh, `pnpm build`)
// and apps/shell. apps/desktop lints in its package.json build instead. Seconds, cached.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** `paths` are repo-root-relative ("apps/shell/src", "packages/ui/src"). */
export function hooksLint(paths) {
  return {
    name: "hooks-lint",
    apply: "build",
    buildStart() {
      try {
        execFileSync("pnpm", ["-w", "-s", "lint", ...paths], { cwd: repo, stdio: ["ignore", 2, 2] });
      } catch (e) {
        // scripts/hooks-lint.sh: exit 1 = real hook errors; anything else (no pnpm, linter failed to install or crashed)
        // keeps its own error so it is not mistaken for a hooks problem.
        if (e && e.status === 1) throw new Error("rules-of-hooks errors (above): fix before building");
        throw e;
      }
    },
  };
}
