import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { SERVERS, defaultDeviceName, discover, normalizeOrigin, siteOrigin, wsUrl, DEFAULT_SETTINGS } from "../src/background/config";
import { ToolError } from "../src/background/hnp";
import { jpegSize } from "../src/background/tools/jpeg";
import { MOD, parseKey } from "../src/background/tools/keymap";
import { isRestrictedUrl } from "../src/background/tools/tabs";
import { fakeFetch } from "./helpers";

describe("restricted URLs", () => {
  it.each([
    "chrome://settings", "chrome-extension://abc/popup.html", "edge://flags", "about:blank", "view-source:https://a.com",
    "https://chromewebstore.google.com/detail/x", "https://chrome.google.com/webstore/category", "devtools://devtools/x",
  ])("%s is restricted", (u) => expect(isRestrictedUrl(u)).toBe(true));
  it.each(["https://example.com", "http://localhost:3000/a", "file:///tmp/a.html", "https://google.com/webstorefront"])("%s is allowed", (u) =>
    expect(isRestrictedUrl(u)).toBe(false));
});

describe("key specs", () => {
  it("parses named keys, characters and modifiers", () => {
    expect(parseKey("Enter").down).toMatchObject({ type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    expect(parseKey("Tab").down).toMatchObject({ type: "rawKeyDown", key: "Tab", windowsVirtualKeyCode: 9 });
    const sel = parseKey("Meta+a");
    expect(sel.modifiers).toBe(MOD.Meta);
    expect(sel.down).toMatchObject({ type: "rawKeyDown", code: "KeyA", commands: ["selectAll"] });
    expect(sel.down.text).toBeUndefined();
    expect(parseKey("Shift+Tab").modifiers).toBe(MOD.Shift);
    expect(parseKey("Control+Shift+ArrowLeft").modifiers).toBe(MOD.Control | MOD.Shift);
    expect(parseKey("esc").down.key).toBe("Escape");
    expect(parseKey("a").down).toMatchObject({ type: "keyDown", text: "a", code: "KeyA" });
    expect(parseKey("Shift+a").down).toMatchObject({ text: "A" });
    expect(parseKey("+").down).toMatchObject({ text: "+" });
    expect(() => parseKey("Hyper+x")).toThrow(ToolError);
    expect(() => parseKey("NotAKey")).toThrow(ToolError);
  });
});

describe("config discovery", () => {
  it("maps settings to a site origin", () => {
    expect(siteOrigin(DEFAULT_SETTINGS)).toBe(SERVERS.production);
    expect(siteOrigin({ ...DEFAULT_SETTINGS, server: "staging" })).toBe(SERVERS.staging);
    expect(siteOrigin({ ...DEFAULT_SETTINGS, server: "custom", customOrigin: "hermes.example.com/x" })).toBe("https://hermes.example.com");
    expect(normalizeOrigin("ftp://x")).toBeNull();
  });

  it("reads config.json (webUrl null → the site is the app)", async () => {
    const ff = fakeFetch({ "GET /config.json": () => ({ json: { apiUrl: "https://api.x/", edgeUrl: "https://edge.x", androidApkUrl: null, webUrl: null } }) });
    const c = await discover("https://www.x", ff.fetch, 42);
    expect(c).toEqual({ siteOrigin: "https://www.x", apiUrl: "https://api.x", edgeUrl: "https://edge.x", appUrl: "https://www.x", fetchedAt: 42 });
    expect(wsUrl(c.edgeUrl)).toBe("wss://edge.x/v1/connect");
    expect(wsUrl("http://127.0.0.1:4011/")).toBe("ws://127.0.0.1:4011/v1/connect");
  });

  it("names the device after browser and OS", () => {
    expect(defaultDeviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit Chrome/131 Safari/537")).toBe("Chrome on Mac");
    expect(defaultDeviceName("Mozilla/5.0 (Windows NT 10.0) Chrome/131 Edg/131")).toBe("Edge on Windows");
  });
});

describe("jpeg size", () => {
  it("reads dimensions from the SOF marker", () => {
    // SOI, APP0 (len 16), SOF0 (len 17) 600x800, EOI — enough for the header parser.
    const app0 = [0xff, 0xe0, 0x00, 0x10, ...Array(14).fill(0)];
    const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x20, 0x02, 0x58, 0x03, ...Array(9).fill(0)];
    const bytes = new Uint8Array([0xff, 0xd8, ...app0, ...sof, 0xff, 0xd9]);
    expect(jpegSize(bytes)).toEqual({ width: 600, height: 800 });
    expect(jpegSize(new Uint8Array(deflateSync(Buffer.from("x"))))).toBeNull();
  });
});

describe("shared ui.css mirrors the design system (QA item 83)", () => {
  it(".badge-warn mixes warn at the same share as packages/ui system.css", async () => {
    const { readFileSync } = await import("node:fs");
    const mix = (css: string) => /\.badge-warn\s*\{[^}]*color-mix\(in oklab, var\(--warn\) (\d+)%/.exec(css)?.[1];
    const ext = mix(readFileSync(new URL("../src/shared/ui.css", import.meta.url), "utf8"));
    const sys = mix(readFileSync(new URL("../../../packages/ui/src/styles/system.css", import.meta.url), "utf8"));
    expect(sys).toBe("45");
    expect(ext).toBe(sys);
  });
});

describe("page_load_failed", () => {
  it("maps Chrome's error-page texts to one clear code", async () => {
    const { mapScriptingError } = await import("../src/background/tools/page");
    for (const m of ["Frame with ID 0 is showing error page", "Cannot access chrome-error://chromewebdata/", "net::ERR_NAME_NOT_RESOLVED"]) {
      const e = mapScriptingError(new Error(m));
      expect(e.code).toBe("page_load_failed");
      expect(e.message).toContain("mistyped");
    }
    expect(mapScriptingError(new Error("Cannot access a chrome:// URL")).code).toBe("restricted_url");
  });
  it("a tab on chrome-error:// is page_load_failed, not restricted", async () => {
    const { assertScriptable } = await import("../src/background/tools/tabs");
    expect(() => assertScriptable({ id: 1, url: "chrome-error://chromewebdata/" } as chrome.tabs.Tab)).toThrow(/didn't load/);
  });
});
