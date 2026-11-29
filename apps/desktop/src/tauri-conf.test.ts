// @vitest-environment node
// The Tauri deb bundler already writes its own Depends (webkit, gtk, appindicator when tray-icon is on); repeating them
// in tauri.conf.json duplicated them in the .deb control file (UX-DEVB-13).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const conf = JSON.parse(readFileSync(path.resolve(__dirname, "../src-tauri/tauri.conf.json"), "utf8"));
const deb: { depends?: string[]; recommends?: string[] } = conf.bundle?.linux?.deb ?? {};
const TAURI_DEFAULTS = ["libwebkit2gtk-4.1-0", "libgtk-3-0", "libayatana-appindicator3-1"];

describe("tauri.conf.json linux deb", () => {
  it("does not repeat Tauri's own deb dependencies", () => {
    for (const p of TAURI_DEFAULTS) expect(deb.depends ?? []).not.toContain(p);
  });
  it("lists no package in both depends and recommends", () => {
    const deps = new Set([...(deb.depends ?? []), ...TAURI_DEFAULTS]);
    expect((deb.recommends ?? []).filter((p) => deps.has(p))).toEqual([]);
  });
  it("has no duplicate recommends", () => {
    const rec = deb.recommends ?? [];
    expect(new Set(rec).size).toBe(rec.length);
  });
});

describe("tauri.conf.json updater (QA-006)", () => {
  it("requires the signed version to match the announced one; feed and key come from cmds.rs, the version from the build", () => {
    expect(conf.plugins.updater.requireSignedVersion).toBe(true);
    expect(conf.plugins.updater.endpoints).toEqual([]);
    expect(conf.version).toBeUndefined();
    expect(conf.plugins.updater.dangerousInsecureTransportProtocol).toBeUndefined();
  });
});

describe("tauri.conf.json linux deb glibc", () => {
  it("depends on the glibc the binaries need, so apt refuses older distributions instead of installing a dead app", () => {
    expect(deb.depends ?? []).toContain("libc6 (>= 2.39)");
  });
});

describe("Windows installer hooks", () => {
  const nsis = conf.bundle?.windows?.nsis ?? {};
  const hooks = readFileSync(path.resolve(__dirname, "../src-tauri", nsis.installerHooks ?? "missing.nsh"), "utf8");
  it("stop the app tree before Tauri's running-app check, on install and uninstall", () => {
    for (const m of ["NSIS_HOOK_PREINSTALL", "NSIS_HOOK_PREUNINSTALL"]) {
      const body = hooks.slice(hooks.indexOf(`!macro ${m}`), hooks.indexOf("!macroend", hooks.indexOf(`!macro ${m}`)));
      expect(body).toContain("VIXI_STOP_APP");
    }
    expect(hooks).toMatch(/taskkill\.exe" \/F \/T \/IM "\$\{MAINBINARYNAME\}\.exe"/);
  });
  it("sign the node out on a real uninstall (not an update) and delete its folders with the app data", () => {
    const pre = hooks.slice(hooks.indexOf("!macro NSIS_HOOK_PREUNINSTALL"));
    expect(pre).toMatch(/\$\{If\} \$UpdateMode <> 1[\s\S]*--home "\$1\\Vixi\\node" logout/);
    const post = hooks.slice(hooks.indexOf("!macro NSIS_HOOK_POSTUNINSTALL"));
    expect(post).toMatch(/\$DeleteAppDataCheckboxState = 1[\s\S]*RMDir \/r "\$1\\Vixi"/);
  });
  it("an upgrade's in-place uninstall (_?=, 'Uninstall before installing') neither stops itself nor signs the node out", () => {
    // The sweep of processes under $INSTDIR skips PowerShell's parent: the in-place uninstall.exe lives there.
    expect(hooks).toMatch(/\$\$me = \(Get-CimInstance Win32_Process -Filter \('ProcessId=' \+ \$\$PID\)\)\.ParentProcessId;/);
    expect(hooks).toContain("$$_.ProcessId -ne $$me");
    const pre = hooks.slice(hooks.indexOf("!macro NSIS_HOOK_PREUNINSTALL"));
    expect(pre).toMatch(/\$\{If\} \$EXEDIR == \$INSTDIR[\s\S]*StrCpy \$2 0[\s\S]*\$\{AndIf\} \$2 = 1[\s\S]*logout/);
  });
});
