// The desktop app's first paint (theme-boot.ts): nothing saved means System, so a first launch in a dark OS opens a dark
// sign-in (it was light until a choice was saved, then flipped once the app followed the OS: a flash).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const boot = async (saved: string | null, osDark: boolean) => {
  if (saved === null) localStorage.removeItem("hermes:theme"); else localStorage.setItem("hermes:theme", saved);
  vi.stubGlobal("matchMedia", (q: string) => ({ media: q, matches: q.includes("dark") && osDark }));
  vi.resetModules();
  await import("./theme-boot");
  return [document.documentElement.dataset.theme, document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content];
};

beforeEach(() => {
  document.head.innerHTML = '<meta name="color-scheme" content="light dark">';
  delete document.documentElement.dataset.theme;
});
afterEach(() => vi.unstubAllGlobals());

describe("desktop theme boot", () => {
  it("follows the OS when nothing is saved", async () => {
    expect(await boot(null, true)).toEqual(["dark", "dark"]);
    expect(await boot(null, false)).toEqual(["light", "light"]);
  });
  it("follows the OS for System", async () => {
    expect(await boot("system", true)).toEqual(["dark", "dark"]);
  });
  it("keeps an explicit choice whatever the OS", async () => {
    expect(await boot("light", true)).toEqual(["light", "light"]);
    expect(await boot("dark", false)).toEqual(["dark", "dark"]);
  });
});
