import { afterEach, expect, it, vi } from "vite-plus/test";

import { assetFor, type DownloadId, fetchLatestRelease, type Release } from "./releases";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("rejects a GitHub API error response instead of returning it as a release", async () => {
  vi.stubGlobal("sessionStorage", { getItem: () => null });
  vi.stubGlobal("fetch", async () =>
    Response.json({ message: "API rate limit exceeded" }, { status: 403 }),
  );

  await expect(fetchLatestRelease()).rejects.toThrow("403");
});

it("finds each download among a release's files", () => {
  const release: Release = {
    tag_name: "v1.0.1",
    html_url: "https://example.com",
    assets: [
      "Vixi-1.0.1-arm64.dmg",
      "Vixi-1.0.1-arm64.dmg.blockmap",
      "Vixi-1.0.1-x64.dmg",
      "Vixi-1.0.1-x64.exe",
      "Vixi-1.0.1-amd64.deb",
      "Vixi-x86_64.AppImage",
      "Vixi-android.apk",
    ].map((name) => ({ name, size: 1, browser_download_url: `https://example.com/${name}` })),
  };
  const names = (
    ["macArm", "macIntel", "windows", "linux", "linuxDeb", "android"] as DownloadId[]
  ).map((id) => assetFor(release, id)?.name);

  expect(names).toEqual([
    "Vixi-1.0.1-arm64.dmg",
    "Vixi-1.0.1-x64.dmg",
    "Vixi-1.0.1-x64.exe",
    "Vixi-x86_64.AppImage",
    "Vixi-1.0.1-amd64.deb",
    "Vixi-android.apk",
  ]);
});
