import { GITHUB_REPOSITORY_URL } from "./site";

export const LATEST_RELEASE_URL = `${GITHUB_REPOSITORY_URL}/releases/latest`;

const LATEST_API_URL = "https://api.github.com/repos/AradHajari/vixi/releases/latest";
const CACHE_KEY = "vixi-release";

/** What each download button gets. File names carry the version, so they are matched by their ending. */
export const DOWNLOADS = {
  macArm: "-arm64.dmg",
  macIntel: "-x64.dmg",
  windows: "-x64.exe",
  linux: "-x86_64.AppImage",
  linuxDeb: "-amd64.deb",
  android: "-android.apk",
} as const;

export type DownloadId = keyof typeof DOWNLOADS;

export interface ReleaseAsset {
  name: string;
  size: number;
  browser_download_url: string;
}

export interface Release {
  tag_name: string;
  html_url: string;
  assets: ReleaseAsset[];
}

export const assetFor = (release: Release, id: DownloadId): ReleaseAsset | undefined =>
  release.assets.find((asset) => asset.name.endsWith(DOWNLOADS[id]));

export async function fetchLatestRelease(): Promise<Release> {
  let cached: string | null = null;
  try {
    cached = sessionStorage.getItem(CACHE_KEY);
  } catch {}
  if (cached) return JSON.parse(cached);

  const response = await fetch(LATEST_API_URL);
  if (!response.ok) throw new Error(`GitHub API responded ${response.status}`);
  const release: Release = await response.json();
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(release));
  } catch {}
  return release;
}
