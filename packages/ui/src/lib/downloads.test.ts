import { afterEach, describe, expect, it, vi } from "vitest";
import { CHROME_ZIP, FILES, downloadUrl } from "./downloads";
import { runtimeConfig } from "./env";

describe("download links", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("are relative without an origin and absolute with one", () => {
    expect(downloadUrl(FILES.mac)).toBe("/files/vixi-ai-mac.zip");
    expect(downloadUrl(FILES.mac, null)).toBe("/files/vixi-ai-mac.zip");
    expect(downloadUrl(CHROME_ZIP, "https://tavix.dev")).toBe("https://tavix.dev/dl/vixi-ai-chrome.zip");
    expect(downloadUrl(CHROME_ZIP, "https://tavix.dev//")).toBe("https://tavix.dev/dl/vixi-ai-chrome.zip");
  });

  it("every installer is a Vixi AI file under /files", () => {
    for (const p of Object.values(FILES)) expect(p).toMatch(/^\/files\/vixi-ai/);
    expect(CHROME_ZIP).toBe("/dl/vixi-ai-chrome.zip");
  });

  it("the APK link ignores the retired NEXT_PUBLIC_ANDROID_APK_URL", () => {
    vi.stubEnv("NEXT_PUBLIC_ANDROID_APK_URL", "https://tavix.dev/files/hermes.apk");
    vi.stubEnv("NEXT_PUBLIC_HERMES_WEB_URL", "");
    vi.stubEnv("HERMES_WEB_URL", "");
    expect(runtimeConfig().androidApkUrl).toBe("/files/vixi-ai.apk");
    vi.stubEnv("NEXT_PUBLIC_HERMES_WEB_URL", "https://tavix.dev/");
    expect(runtimeConfig().androidApkUrl).toBe("https://tavix.dev/files/vixi-ai.apk");
  });
});
