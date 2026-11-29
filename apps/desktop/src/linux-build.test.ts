// @vitest-environment node
// QA round 3: the Linux/Windows Docker builds (scripts/linux/).
//  #77: concurrent builds shared the BuildKit target/tauri cache mounts (default id = target path, sharing=shared), so one build's
//       `rm -rf target/release/bundle` broke the other's linuxdeploy run. Each Dockerfile now has its own locked, per-channel caches.
//  #78: the AppImage on glibc < 2.39 failed with raw loader errors; AppRun-glibc.sh now goes in front of AppRun and says why.
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const linux = path.resolve(__dirname, "../scripts/linux");
const read = (f: string) => readFileSync(path.join(linux, f), "utf8");

/** The cache mounts of every RUN step as {target, id, sharing}. */
function cacheMounts(dockerfile: string) {
  return [...dockerfile.matchAll(/--mount=type=cache,([^\s\\]+)/g)].map((m) => {
    const o = Object.fromEntries(m[1].split(",").map((kv) => kv.split("=") as [string, string]));
    return { target: o.target, id: o.id ?? o.target, sharing: o.sharing ?? "shared" };
  });
}

describe("Linux/Windows Dockerfile caches (#77)", () => {
  const lin = cacheMounts(read("Dockerfile"));
  const win = cacheMounts(read("Dockerfile.windows"));

  it("locks the target and tool caches, with a per-channel id per Dockerfile", () => {
    for (const m of [...lin, ...win].filter((m) => ["/work/src-tauri/target", "/root/.cache/tauri", "/xwin"].includes(m.target))) {
      expect(m.sharing, m.target).toBe("locked");
      expect(m.id, m.target).toContain("${TAVIX_ENV}");
    }
    const linTarget = lin.find((m) => m.target === "/work/src-tauri/target")!;
    const winTarget = win.find((m) => m.target === "/work/src-tauri/target")!;
    expect(linTarget.id).not.toBe(winTarget.id);
    expect(lin.find((m) => m.target === "/root/.cache/tauri")?.sharing).toBe("locked");
  });
});

describe("AppImage glibc guard (#78)", () => {
  /** Runs AppRun-glibc.sh from a fake AppDir whose AppRun.vixi-real records that it ran; getconf prints `libc` (null: no getconf). */
  function run(libc: string | null) {
    const d = mkdtempSync(path.join(tmpdir(), "apprun-"));
    const appdir = path.join(d, "appdir"), bin = path.join(d, "bin");
    mkdirSync(appdir); mkdirSync(bin);
    copyFileSync(path.join(linux, "AppRun-glibc.sh"), path.join(appdir, "AppRun"));
    writeFileSync(path.join(appdir, "AppRun.vixi-real"), `#!/bin/sh\necho "$@" > "${d}/ran"\n`);
    chmodSync(path.join(appdir, "AppRun"), 0o755); chmodSync(path.join(appdir, "AppRun.vixi-real"), 0o755);
    writeFileSync(path.join(bin, "getconf"), libc === null ? "#!/bin/sh\nexit 1\n" : `#!/bin/sh\n[ "$1" = GNU_LIBC_VERSION ] && echo "${libc}"\n`);
    chmodSync(path.join(bin, "getconf"), 0o755);
    const r = spawnSync(path.join(appdir, "AppRun"), ["--flag", "x"], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` } });
    return { status: r.status, err: r.stderr, ran: existsSync(path.join(d, "ran")) ? readFileSync(path.join(d, "ran"), "utf8").trim() : null };
  }

  it.each(["glibc 2.36", "glibc 2.31", "glibc 2.38", "glibc 1.99"])("refuses %s with a clear message", (libc) => {
    const r = run(libc);
    expect(r.status).toBe(1);
    expect(r.err).toContain("Vixi AI needs glibc 2.39+ (Ubuntu 24.04 / Debian 13 or newer)");
    expect(r.ran).toBeNull();
  });

  it.each(["glibc 2.39", "glibc 2.41", "glibc 3.0", null])("starts the app on %s", (libc) => {
    const r = run(libc);
    expect(r.status).toBe(0);
    expect(r.ran).toBe("--flag x");
  });

  it("is applied to the AppImage by the Linux build", () => {
    expect(read("Dockerfile")).toMatch(/appimage-glibc-guard\.sh \/work\/AppRun-glibc\.sh target\/release\/bundle\/appimage\/\*\.AppImage/);
    expect(readFileSync(path.resolve(__dirname, "../scripts/build-linux.sh"), "utf8")).toContain("scripts/linux/appimage-glibc-guard.sh");
  });

  it("recomputes the runtime's .digest_md5 before replacing the image (it covers the repacked squashfs)", () => {
    const guard = read("appimage-glibc-guard.sh");
    expect(guard).toMatch(/for s in \.digest_md5 \.sha256_sig \.sig_key/);
    expect(guard.indexOf('redigest "$work/new"')).toBeGreaterThan(-1);
    expect(guard.indexOf('redigest "$work/new"')).toBeLessThan(guard.indexOf('mv "$work/new" "$img"'));
  });
});
