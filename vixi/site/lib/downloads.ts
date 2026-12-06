/**
 * Release assets. The one place the release process updates: file names on the GitHub Release ("latest" redirects
 * to the newest tag), app store pages once they exist, and the minimum OS versions shown on /downloads.
 */
import { RELEASES_URL } from "./site";

const asset = (file: string) => `${RELEASES_URL}/download/${file}`;

export type Platform = "mac" | "windows" | "linux" | "ios" | "android";

export type Download = {
  /** Stable id the /downloads page looks items up by. */
  id: "mac-arm64" | "mac-x64" | "win-x64" | "linux-appimage" | "linux-deb" | "ios-store" | "android-apk" | "android-play";
  platform: Platform;
  /** Shown as the file or store name. */
  file: string;
  url: string;
  /** Minimum OS, shown under the name. */
  requires: string;
  /** false: not published yet, so the button says "Coming soon" and does not link. */
  available: boolean;
};

export const DESKTOP_DOWNLOADS: Download[] = [
  { id: "mac-arm64", platform: "mac", file: "Vixi-mac-arm64.dmg", url: asset("Vixi-mac-arm64.dmg"), requires: "macOS 13 or later · Apple silicon", available: true },
  { id: "mac-x64", platform: "mac", file: "Vixi-mac-x64.dmg", url: asset("Vixi-mac-x64.dmg"), requires: "macOS 13 or later · Intel", available: true },
  { id: "win-x64", platform: "windows", file: "Vixi-win-x64.msixbundle", url: asset("Vixi-win-x64.msixbundle"), requires: "Windows 10 (1809) or later · 64-bit", available: true },
  { id: "linux-appimage", platform: "linux", file: "Vixi-linux-x86_64.AppImage", url: asset("Vixi-linux-x86_64.AppImage"), requires: "Most distributions · x86_64", available: true },
  { id: "linux-deb", platform: "linux", file: "Vixi-linux-amd64.deb", url: asset("Vixi-linux-amd64.deb"), requires: "Debian, Ubuntu · x86_64", available: true },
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
