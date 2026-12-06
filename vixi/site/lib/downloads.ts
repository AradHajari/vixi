/**
 * Release assets. The one place the release process updates: file names on the GitHub Release ("latest" redirects
 * to the newest tag), app store pages once they exist, and the minimum OS versions shown on /downloads.
 */
import { RELEASES_URL } from "./site";

const asset = (file: string) => `${RELEASES_URL}/download/${file}`;

/**
 * The desktop release the buttons download. electron-builder names every installer
 * `Vixi-<version>-<os>-<arch>.<ext>` (apps/desktop/electron-builder.config.cjs artifactName), so a direct link needs
 * the version: the release build sets VIXI_DESKTOP_VERSION (for example `0.3.1`) when it builds the site. Without
 * it the buttons open the latest release's page, where every asset is listed.
 */
export const DESKTOP_VERSION = (process.env.VIXI_DESKTOP_VERSION ?? "").trim().replace(/^v/, "");

/** A versioned desktop asset: its file name and download URL (the latest release page while no version is set). */
function desktopAsset(suffix: string, kind: string) {
  if (!DESKTOP_VERSION) return { file: kind, url: RELEASES_URL };
  const file = `Vixi-${DESKTOP_VERSION}-${suffix}`;
  return { file, url: asset(file) };
}

export type Platform = "mac" | "windows" | "linux" | "ios" | "android";

export type Download = {
  /** Stable id the /downloads page looks items up by. */
  id: "mac-arm64" | "mac-x64" | "win-x64" | "linux-appimage" | "linux-appimage-arm64" | "linux-deb" | "ios-store" | "android-apk" | "android-play";
  platform: Platform;
  /** Shown as the file or store name. */
  file: string;
  url: string;
  /** Minimum OS, shown under the name. */
  requires: string;
  /** false: not published yet, so the button says "Coming soon" and does not link. */
  available: boolean;
};

/** Built today: macOS Apple silicon, Windows x64 (an unsigned NSIS installer) and Linux AppImages (x86_64, arm64). Intel Mac and .deb are not built yet. */
export const DESKTOP_DOWNLOADS: Download[] = [
  { id: "mac-arm64", platform: "mac", ...desktopAsset("mac-arm64.dmg", "DMG · Apple silicon"), requires: "macOS 13 or later · Apple silicon", available: true },
  { id: "mac-x64", platform: "mac", ...desktopAsset("mac-x64.dmg", "DMG · Intel"), requires: "macOS 13 or later · Intel", available: false },
  { id: "win-x64", platform: "windows", ...desktopAsset("win-x64.exe", "Installer · 64-bit"), requires: "Windows 10 or later · 64-bit", available: true },
  { id: "linux-appimage", platform: "linux", ...desktopAsset("linux-x86_64.AppImage", "AppImage · x86_64"), requires: "Most distributions · x86_64 and arm64", available: true },
  { id: "linux-appimage-arm64", platform: "linux", ...desktopAsset("linux-arm64.AppImage", "AppImage · arm64"), requires: "Most distributions · arm64", available: true },
  { id: "linux-deb", platform: "linux", ...desktopAsset("linux-amd64.deb", "deb"), requires: "Debian, Ubuntu · x86_64", available: false },
];

export const MOBILE_DOWNLOADS: Download[] = [
  { id: "ios-store", platform: "ios", file: "App Store", url: "https://apps.apple.com/app/vixi-ai", requires: "iOS 17 or later", available: false },
  { id: "android-apk", platform: "android", file: "Vixi-android.apk", url: asset("Vixi-android.apk"), requires: "Android 10 or later", available: true },
  { id: "android-play", platform: "android", file: "Google Play", url: "https://play.google.com/store/apps/details?id=dev.tavix.vixi", requires: "Android 10 or later", available: false },
];

/** Self-host: the compose file and install script on the release. */
export const SELF_HOST = {
  compose: asset("docker-compose.yml"),
  install: `curl -fsSL ${asset("install.sh")} | sh`,
};

export const ALL_DOWNLOADS = [...DESKTOP_DOWNLOADS, ...MOBILE_DOWNLOADS];

/** One download by id (throws at build time if a release entry is renamed without updating the page). */
export function download(id: Download["id"]): Download {
  const d = ALL_DOWNLOADS.find((x) => x.id === id);
  if (!d) throw new Error(`unknown download ${id}`);
  return d;
}
