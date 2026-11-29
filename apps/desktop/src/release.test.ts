// @vitest-environment node
// QA-006 desktop auto-update: version derivation, feed layout, manifests and signatures (scripts/release/updater-lib.mjs), the
// committed updater keys, and the QA-002 .deb control rewrite (scripts/linux/deb-control.mjs).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
// @ts-expect-error plain .mjs release scripts (no types)
import * as lib from "../scripts/release/updater-lib.mjs";
// @ts-expect-error plain .mjs release scripts (no types)
import { desktopKeys } from "../scripts/release/updater-keys.mjs";
// @ts-expect-error plain .mjs release scripts (no types)
import { publishCommand, stagePlan } from "../scripts/release/stage-from-installers.mjs";
import { moveToRecommends } from "../scripts/linux/deb-control.mjs";
// @ts-expect-error plain .mjs release scripts (no types)
import { privateKeyFromSeed, publicKeyHex } from "../scripts/release/update-signing.mjs";

const root = path.resolve(__dirname, "..");
const json = (p: string) => JSON.parse(readFileSync(path.join(root, p), "utf8"));
const sk = privateKeyFromSeed("02".repeat(32));
const pkHex: string = publicKeyHex(sk);

describe("desktop version", () => {
  it("is YY.MDD.HHMM in UTC", () => {
    expect(lib.versionFromDate(new Date("2026-11-09T14:30:00Z"))).toBe("26.1109.1430");
    expect(lib.versionFromDate(new Date("2027-01-05T00:07:00Z"))).toBe("27.105.7");
  });
  it("only grows with time and is always newer than the 0.1.0 installs", () => {
    const times = ["2026-11-09T09:05:00Z", "2026-11-09T09:06:00Z", "2026-11-09T23:59:00Z", "2026-11-10T00:00:00Z", "2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z"];
    const vs = times.map((t) => lib.versionFromDate(new Date(t)));
    for (let i = 1; i < vs.length; i++) expect(lib.compareVersions(vs[i], vs[i - 1])).toBeGreaterThan(0);
    expect(lib.compareVersions(vs[0], "0.1.0")).toBeGreaterThan(0);
  });
  it("keeps every part within the Windows file-version limit", () => {
    for (const p of lib.parseVersion(lib.versionFromDate(new Date("2099-12-31T23:59:00Z")))) expect(p).toBeLessThanOrEqual(65535);
    expect(() => lib.parseVersion("1.70000.0")).toThrow();
    expect(() => lib.parseVersion("26.01.1")).toThrow(); // no leading zeros (semver)
  });
  it("uses the commit time for a clean tree (all platforms agree), now for a dirty one, and the override first", () => {
    const commitEpoch = Date.parse("2026-11-09T14:30:00Z") / 1000;
    const now = new Date("2026-11-10T08:00:00Z");
    expect(lib.deriveVersion({ commitEpoch, dirty: false, now })).toBe("26.1109.1430");
    expect(lib.deriveVersion({ commitEpoch, dirty: true, now })).toBe("26.1110.800");
    expect(lib.deriveVersion({ override: "26.1109.1431", commitEpoch, dirty: false, now })).toBe("26.1109.1431");
    expect(() => lib.deriveVersion({ override: "next", commitEpoch, dirty: false, now })).toThrow();
  });
  it("refuses to publish a version that is not newer than the live one", () => {
    expect(() => lib.assertNewer("26.1109.1430", "26.1109.1430")).toThrow(/not newer/);
    expect(() => lib.assertNewer("26.1109.905", "26.1109.1430")).toThrow(/not newer/);
    expect(() => lib.assertNewer("26.1109.905", "26.1109.1430", true)).not.toThrow();
    expect(() => lib.assertNewer("26.1109.1431", "26.1109.1430")).not.toThrow();
    expect(() => lib.assertNewer("26.1109.1431", null)).not.toThrow();
  });
});

describe("signatures (minisign, as tauri-plugin-updater verifies them)", () => {
  const key = lib.tauriPublicKey(pkHex);
  const bytes = Buffer.from("an update archive");
  const sig = lib.signUpdate(bytes, { fileName: "Vixi-AI_26.1109.1430_aarch64.app.tar.gz", version: "26.1109.1430", privateKey: sk, pkHex, timestamp: 1 });
  it("round-trips and records the version in the signed comment", () => {
    expect(lib.verifyUpdate(bytes, sig, key)).toBe("26.1109.1430");
    const text = Buffer.from(sig, "base64").toString();
    expect(text).toContain("trusted comment: timestamp:1\tfile:Vixi-AI_26.1109.1430_aarch64.app.tar.gz\tversion:26.1109.1430");
  });
  it("rejects another file, another key and a tampered comment", () => {
    expect(() => lib.verifyUpdate(Buffer.from("other"), sig, key)).toThrow(/does not match/);
    expect(() => lib.verifyUpdate(bytes, sig, lib.tauriPublicKey(publicKeyHex(privateKeyFromSeed("03".repeat(32)))))).toThrow(/different key/);
    const forged = Buffer.from(Buffer.from(sig, "base64").toString().replace("version:26.1109.1430", "version:99.1.1")).toString("base64");
    expect(() => lib.verifyUpdate(bytes, forged, key)).toThrow(/global/);
  });
  it("the Rust test fixture is what this signer produces", () => {
    const fx = json("src-tauri/fixtures/updater-signature.json");
    const fsk = privateKeyFromSeed("01".repeat(32));
    expect(fx.pubkey).toBe(lib.tauriPublicKey(publicKeyHex(fsk)));
    expect(lib.verifyUpdate(Buffer.from(fx.data), fx.signature, fx.pubkey)).toBe(fx.version);
  });
  it("the committed desktop keys are the live-update keys in minisign form, one per channel", () => {
    const committed = json("src-tauri/updater-keys.json");
    expect(committed).toEqual(desktopKeys());
    expect(committed.staging).not.toBe(committed.production);
  });
});

describe("feed and manifests", () => {
  const signed = { app: "S-APP", appimage: "S-AI", deb: "S-DEB", nsis: "S-NSIS" };
  const at = new Date("2026-11-09T14:31:00Z");
  it("one manifest per platform under the channel, artifacts under the version", () => {
    expect(lib.feedUrl("production", "darwin", "aarch64")).toBe("https://tavix.dev/files/desktop/production/latest-darwin-aarch64.json");
    expect(lib.feedUrl("staging", "windows", "x86_64")).toBe("https://tavix.dev/files/desktop/staging/latest-windows-x86_64.json");
    expect(() => lib.feedUrl("dev", "linux", "x86_64")).toThrow();
  });
  it("mac: the .app.tar.gz for darwin-aarch64 (with and without the bundle type)", () => {
    const m = lib.buildManifest({ platform: "mac", channel: "production", version: "26.1109.1430", signed, pubDate: at });
    expect(m).toEqual({
      version: "26.1109.1430", notes: "Vixi AI 26.1109.1430", pub_date: "2026-11-09T14:31:00.000Z",
      platforms: {
        "darwin-aarch64-app": { url: "https://tavix.dev/files/desktop/production/26.1109.1430/Vixi-AI_26.1109.1430_aarch64.app.tar.gz", signature: "S-APP" },
        "darwin-aarch64": { url: "https://tavix.dev/files/desktop/production/26.1109.1430/Vixi-AI_26.1109.1430_aarch64.app.tar.gz", signature: "S-APP" },
      },
    });
  });
  it("linux: a .deb install gets the .deb, an AppImage (and the fallback key) the AppImage", () => {
    const m = lib.buildManifest({ platform: "linux", channel: "staging", version: "26.1109.1430", signed, pubDate: at, notes: "Fixes" });
    expect(m.notes).toBe("Fixes");
    expect(m.platforms["linux-x86_64-deb"].url).toMatch(/\/staging\/26\.1109\.1430\/Vixi-AI_26\.1109\.1430_amd64\.deb$/);
    expect(m.platforms["linux-x86_64-appimage"].url).toMatch(/_amd64\.AppImage$/);
    expect(m.platforms["linux-x86_64"]).toEqual(m.platforms["linux-x86_64-appimage"]);
    expect(m.platforms["linux-x86_64-deb"].signature).toBe("S-DEB");
  });
  it("windows: the NSIS installer itself", () => {
    const m = lib.buildManifest({ platform: "windows", channel: "production", version: "26.1109.1430", signed, pubDate: at });
    expect(Object.keys(m.platforms).sort()).toEqual(["windows-x86_64", "windows-x86_64-nsis"]);
    expect(m.platforms["windows-x86_64-nsis"].url).toMatch(/Vixi-AI_26\.1109\.1430_x64-setup\.exe$/);
  });
  it("installers: production replaces the download-page files, staging gets its own folder (item 41)", () => {
    expect(lib.installerPath("production", "vixi-ai-windows-setup.exe")).toBe("vixi-ai-windows-setup.exe");
    expect(lib.installerPath("staging", "vixi-ai-windows-setup.exe")).toBe("desktop/staging/installers/vixi-ai-windows-setup.exe");
    for (const n of lib.INSTALLER_NAMES) expect(lib.installerPath("staging", n)).not.toBe(lib.installerPath("production", n));
    expect(() => lib.installerPath("staging", "../vixi-ai.apk")).toThrow();
    expect(() => lib.installerPath("dev", "vixi-ai-mac.zip")).toThrow();
  });
  it("refuses a platform without its signed artifacts", () => {
    expect(() => lib.buildManifest({ platform: "linux", channel: "production", version: "26.1109.1430", signed: { appimage: "x" } })).toThrow(/deb/);
  });
});

describe(".deb control (QA-002)", () => {
  const control = [
    "Package: vixi-ai", "Version: 26.1109.1430", "Architecture: amd64",
    "Depends: libwebkit2gtk-4.1-0, libgtk-3-0, libayatana-appindicator3-1",
    "Recommends: policykit-1, python3-gi,", " xdotool", "Description: Vixi AI", " for your computer", "",
  ].join("\n");
  it("moves the tray library to Recommends and keeps everything else", () => {
    const out = moveToRecommends(control, ["libayatana-appindicator3-1"]);
    expect(out).toContain("Depends: libwebkit2gtk-4.1-0, libgtk-3-0\n");
    expect(out).toContain("Recommends: policykit-1, python3-gi, xdotool, libayatana-appindicator3-1\n");
    expect(out).toContain("Description: Vixi AI\n for your computer\n");
    expect(moveToRecommends(out, ["libayatana-appindicator3-1"])).toBe(out); // idempotent
  });
  it("adds a Recommends field when there is none, drops an empty Depends, and keeps version constraints", () => {
    const out = moveToRecommends("Package: x\nDepends: libayatana-appindicator3-1 (>= 0.5)\n", ["libayatana-appindicator3-1"]);
    expect(out).toBe("Package: x\nRecommends: libayatana-appindicator3-1 (>= 0.5)\n");
  });
});

describe("staging existing installers for the update feed", () => {
  it("lays each platform out the way publish-desktop reads it, only when its files are all there", () => {
    const all = stagePlan("26.1109.1510", () => true);
    expect(Object.keys(all)).toEqual(["mac", "linux", "windows"]);
    expect(all.linux.map((s: { to: string }) => s.to)).toEqual(["appimage/Vixi-AI_26.1109.1510_amd64.AppImage", "deb/vixi-ai_26.1109.1510_amd64.deb"]);
    expect(all.windows[0].to).toBe("nsis/Vixi-AI_26.1109.1510_x64-setup.exe");
    expect(Object.keys(stagePlan("26.1109.1510", (f: string) => f === "vixi-ai-linux.deb"))).toEqual([]);
    expect(Object.keys(stagePlan("26.1109.1510", (f: string) => f.endsWith(".exe")))).toEqual(["windows"]);
  });
  it("prints a dry-run publish command (no --upload)", () => {
    const c = publishCommand({ channel: "staging", out: "/tmp/s", platforms: ["linux", "windows"] });
    expect(c).toBe("node apps/desktop/scripts/publish-desktop.mjs --channel staging --linux /tmp/s/linux --windows /tmp/s/windows");
    expect(c).not.toContain("--upload");
  });
});
