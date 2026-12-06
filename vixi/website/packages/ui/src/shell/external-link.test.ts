import { describe, expect, it } from "vitest";
import { externalLinkTarget } from "./external-link";

const page = { href: "tauri://localhost/app/connections", origin: "tauri://localhost" };
const web = "https://tavix.dev";
const isApp = (p: string) => p.startsWith("/app");
const link = (href: string, download = false, target = "") => ({ href, download, target });

describe("externalLinkTarget", () => {
  it("opens a download from the web origin (Chrome zip, installers) in the system browser", () => {
    expect(externalLinkTarget(link("https://tavix.dev/dl/vixi-ai-chrome.zip", true), page, web, isApp)).toBe("https://tavix.dev/dl/vixi-ai-chrome.zip");
  });
  it("leaves same-origin and blob/data downloads to the webview", () => {
    expect(externalLinkTarget(link("blob:tauri://localhost/123", true), page, web, isApp)).toBeNull();
    expect(externalLinkTarget(link("data:text/plain,hi", true), page, web, isApp)).toBeNull();
    const cap = { href: "https://localhost/app", origin: "https://localhost" };
    expect(externalLinkTarget(link("/export.csv", true), cap, web, isApp)).toBeNull();
  });
  it("keeps in-app routes, sends marketing pages and other sites out", () => {
    const cap = { href: "https://localhost/app", origin: "https://localhost" };
    expect(externalLinkTarget(link("/app/chat"), cap, web, isApp)).toBeNull();
    expect(externalLinkTarget(link("/downloads"), cap, web, isApp)).toBe("https://tavix.dev/downloads");
    expect(externalLinkTarget(link("/app/chat", false, "_blank"), cap, web, isApp)).toBe("https://tavix.dev/app/chat");
    expect(externalLinkTarget(link("https://example.com/x"), page, web, isApp)).toBe("https://example.com/x");
  });
});

import { isOAuthUrl } from "./external-link";
describe("isOAuthUrl", () => {
  it("allows known OAuth hosts over https only", () => {
    expect(isOAuthUrl("https://accounts.google.com/o/oauth2/v2/auth?x=1")).toBe(true);
    expect(isOAuthUrl("https://foo.slack.com/oauth")).toBe(true);
    expect(isOAuthUrl("http://accounts.google.com/")).toBe(false);
    expect(isOAuthUrl("https://evilaccounts.google.com.example.com/")).toBe(false);
    expect(isOAuthUrl("https://example.com/")).toBe(false);
    expect(isOAuthUrl("nonsense")).toBe(false);
  });
});
