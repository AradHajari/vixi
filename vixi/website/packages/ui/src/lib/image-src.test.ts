import { describe, expect, it } from "vitest";
import { classifyImageSrc, safeExternalHref, shotSrc } from "./image-src";

describe("classifyImageSrc", () => {
  it("never loads an arbitrary host by itself (the exfiltration in the review)", () => {
    expect(classifyImageSrc("https://evil.example/p.png?d=%2E%2Essh%2Fconfig")).toBe("external");
    expect(classifyImageSrc("http://tavix.dev/x.png")).toBe("blocked");
    expect(classifyImageSrc("https://tavix.dev.evil.example/x.png")).toBe("external");
    expect(classifyImageSrc("https://eviltavix.dev/x.png")).toBe("external");
    expect(classifyImageSrc("//evil.example/x.png")).toBe("blocked");
    expect(classifyImageSrc("javascript:alert(1)")).toBe("blocked");
    expect(classifyImageSrc("data:image/svg+xml;base64,PHN2Zz4=")).toBe("blocked");
    expect(classifyImageSrc("data:text/html;base64,PGI+")).toBe("blocked");
  });
  it("allows our hosts, same origin and raster data URLs", () => {
    expect(classifyImageSrc("https://files.tavix.dev/a.png")).toBe("own");
    expect(classifyImageSrc("https://app.tavix.dev/a.png")).toBe("own");
    expect(classifyImageSrc("https://staging.example/a.png", "staging.example")).toBe("own");
    expect(classifyImageSrc("/api/x.png")).toBe("own");
    expect(classifyImageSrc("data:image/png;base64,iVBORw0KGgo=")).toBe("data");
  });
  it("only hands https links to the click-to-open path", () => {
    expect(safeExternalHref("https://evil.example/p.png")).toBe("https://evil.example/p.png");
    expect(safeExternalHref("http://evil.example/p.png")).toBeNull();
    expect(safeExternalHref("javascript:alert(1)")).toBeNull();
  });
});

describe("shotSrc (workspace and tool-card screenshots)", () => {
  it("real screenshots are same-origin: inline data: rasters and blob: URLs from the bearer-fetched file", () => {
    expect(shotSrc("data:image/png;base64,iVBORw0KGgo=")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(shotSrc("data:image/jpeg;base64,/9j/4AAQ")).not.toBeNull();
    expect(shotSrc("blob:https://app.tavix.dev/3f2c")).toBe("blob:https://app.tavix.dev/3f2c");
    expect(shotSrc("https://files.tavix.dev/s/1.png")).not.toBeNull();
  });
  it("a URL on someone else's host is never rendered, so the page never calls out to it", () => {
    expect(shotSrc("https://evil.example/shot.png?d=secret")).toBeNull();
    expect(shotSrc("http://tavix.dev/s.png")).toBeNull();
    expect(shotSrc("data:text/html;base64,PGI+")).toBeNull();
    expect(shotSrc(undefined)).toBeNull();
  });
});
