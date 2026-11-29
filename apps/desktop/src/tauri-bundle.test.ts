// @vitest-environment node
// QA round 2c: scripts/linux/tauri-bundle.sh (used by both Linux/Windows Dockerfiles) compiles once, retries only `tauri bundle`,
// prints the bundler's own output on failure and never hides tauri's exit status (the old `| tail -30` did on Windows).
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const script = path.resolve(__dirname, "../scripts/linux/tauri-bundle.sh");

/** Runs the script with a fake `tauri` on PATH: `build` exits buildRc, `bundle` fails failBundles times (failure text in its output). */
function run(opts: { buildRc?: number; failBundles?: number; zeroExitFailure?: boolean; attempts?: number }) {
  const d = mkdtempSync(path.join(tmpdir(), "tauri-bundle-"));
  const bin = path.join(d, "bin");
  mkdirSync(bin);
  const fail = opts.zeroExitFailure ? "echo 'Error failed to bundle project: `No such file or directory (os error 2)`'; exit 0" : "echo 'linuxdeploy: ERROR: could not find dependency libfoo.so'; exit 1";
  writeFileSync(path.join(bin, "tauri"), `#!/bin/sh
echo "$*" >> "${d}/calls"
case "$1" in
  build) echo "    Finished release"; exit ${opts.buildRc ?? 0} ;;
  bundle) n=$(cat "${d}/n" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "${d}/n"
    [ -e "${d}/out/bundle/stale" ] && { echo "stale bundle dir reused"; exit 3; }
    mkdir -p "${d}/out/bundle"
    if [ $n -le ${opts.failBundles ?? 0} ]; then : > "${d}/out/bundle/stale"; ${fail}; fi
    echo "    Finished 1 bundle at: ${d}/out/bundle/app.deb"; exit 0 ;;
esac`);
  chmodSync(path.join(bin, "tauri"), 0o755);
  const r = spawnSync("sh", [script, path.join(d, "out/bundle"), "deb,appimage", "-", "--", "--config", '{"version":"1.2.3"}'], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, BUNDLE_LOG_DIR: path.join(d, "logs"), BUNDLE_RETRY_SLEEP: "0", BUNDLE_ATTEMPTS: String(opts.attempts ?? 5) },
  });
  const calls = existsSync(path.join(d, "calls")) ? readFileSync(path.join(d, "calls"), "utf8").trim().split("\n") : [];
  return { status: r.status, out: r.stdout + r.stderr, calls };
}

describe("tauri-bundle.sh", () => {
  it("compiles once and retries only the bundling, from a clean bundle folder, printing the bundler's error", () => {
    const r = run({ failBundles: 2 });
    expect(r.status).toBe(0);
    expect(r.calls.filter((c) => c.startsWith("build"))).toEqual(['build --no-bundle --config {"version":"1.2.3"}']);
    expect(r.calls.filter((c) => c.startsWith("bundle"))).toEqual(Array(3).fill('bundle --verbose --bundles deb,appimage --config {"version":"1.2.3"}'));
    expect(r.out).toContain("linuxdeploy: ERROR: could not find dependency libfoo.so");
    expect(r.out).toContain("bundled on attempt 3/5");
  });

  it("fails with tauri's status when every attempt fails", () => {
    const r = run({ failBundles: 9, attempts: 2 });
    expect(r.status).toBe(1);
    expect(r.out).toContain("bundling failed 2 times");
  });

  it("treats 'failed to bundle' as a failure even when tauri exits 0", () => {
    const r = run({ failBundles: 9, attempts: 1, zeroExitFailure: true });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("failed to bundle project");
  });

  it("stops before bundling when the compile fails", () => {
    const r = run({ buildRc: 101 });
    expect(r.status).toBe(101);
    expect(r.calls.some((c) => c.startsWith("bundle"))).toBe(false);
  });
});
