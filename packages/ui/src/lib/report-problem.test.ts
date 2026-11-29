import { describe, expect, it } from "vitest";
import {
  handleReportRequests, requestReportDialog,
  NOTE_MAX, SCREENSHOT_MAX_B64, buildWebReport, newReportId, reportBody, reportMailto, safePage, scrubPath, shortBrowser, shortOs,
  toFeedbackPayload, webEnv, webReportMailto,
} from "./report-problem";

const ctx = { page: "/app/settings", version: "0.1.0", userAgent: "UA", at: "2026-10-19T12:00:00.000Z", language: "en-CA" };

describe("report a problem", () => {
  it("drops query and hash from the page", () => {
    expect(safePage("https://tavix.dev/app?s=abc&code=ABCD-2345#x")).toBe("/app");
    expect(safePage("/app/devices?x=1")).toBe("/app/devices");
  });
  it("includes page, version and time, and marks offline", () => {
    const b = reportBody({ ...ctx, online: false }, "It broke");
    expect(b).toContain("It broke");
    expect(b).toContain("Page: /app/settings");
    expect(b).toContain("Vixi AI web version: 0.1.0");
    expect(b).toContain("Connection: offline");
  });
  it("builds an encoded mailto to support", () => {
    const m = reportMailto(ctx);
    expect(m.startsWith("mailto:support@tavix.dev?subject=")).toBe(true);
    expect(m).not.toContain("\n");
    expect(decodeURIComponent(m.split("body=")[1])).toContain("Page: /app/settings");
  });
});


const MAC_CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const web = { kind: "web", device: { platform: "web" } };

describe("web report (POST /v1/feedback)", () => {
  it("scrubs ids from the page path and drops query and hash", () => {
    expect(scrubPath("/app?s=3f2a9c1e-aaaa-bbbb-cccc-1234567890ab")).toBe("/app");
    expect(scrubPath("/app/learn/print/chat/3f2a9c1e-aaaa-bbbb-cccc-1234567890ab?print=1")).toBe("/app/learn/print/chat/:id");
    expect(scrubPath("/app/settings#coding")).toBe("/app/settings");
    expect(scrubPath("")).toBe("/");
  });
  it("names the browser and OS shortly", () => {
    expect(shortBrowser(MAC_CHROME)).toBe("Chrome 131");
    expect(shortOs(MAC_CHROME)).toBe("macOS 10.15");
    expect(shortBrowser(IPHONE)).toBe("Safari 18.1");
    expect(shortOs(IPHONE)).toBe("iOS 18.1");
    expect(shortBrowser("weird")).toBe("Browser");
  });
  it("clips every env string to 200 characters", () => {
    const env = webEnv(web, { version: "v".repeat(500), online: true, userAgent: MAC_CHROME, locale: "x".repeat(300), path: "/app", instanceStatus: "running" });
    for (const v of Object.values(env)) if (typeof v === "string") expect(v.length).toBeLessThanOrEqual(200);
    expect(env).toMatchObject({ platform: "web", shell: "web", device: "Chrome 131", screen: "/app", signedIn: true, online: true, instanceStatus: "running" });
    const app = webEnv({ kind: "mobile", device: { platform: "ios" } }, { version: "1", online: false, userAgent: IPHONE, path: "/app/settings" });
    expect(app).toMatchObject({ platform: "ios", shell: "mobile", locale: null, instanceStatus: null, online: false });
  });
  it("trims and clips the note, drops an oversized screenshot, and builds the phone's payload shape", () => {
    const env = webEnv(web, { version: "1.2.3", online: true, userAgent: MAC_CHROME, path: "/app" });
    const r = buildWebReport({ id: "rep_abcdef", note: `  ${"a".repeat(NOTE_MAX + 50)}  `, env, now: 0 });
    expect(r.note.length).toBe(NOTE_MAX);
    expect(r.at).toBe("1970-01-01T00:00:00.000Z");
    expect(toFeedbackPayload(r)).toEqual({ kind: "problem", note: r.note, env, at: r.at });
    const big = buildWebReport({ id: "rep_abcdef", note: "x", env, screenshot: { mime: "image/jpeg", base64: "A".repeat(SCREENSHOT_MAX_B64 + 1) } });
    expect(big.screenshot).toBeUndefined();
    const shot = { mime: "image/jpeg" as const, base64: "AAAA" };
    expect(toFeedbackPayload(buildWebReport({ id: "rep_abcdef", note: "x", env, screenshot: shot })).screenshot).toEqual(shot);
  });
  it("makes ids the server accepts", () => {
    for (let i = 0; i < 20; i++) expect(newReportId()).toMatch(/^[A-Za-z0-9_-]{6,64}$/);
    expect(newReportId(() => 0)).toBe("rep_0000000000000000");
  });
  it("has an email fallback with the details", () => {
    const env = webEnv(web, { version: "1.2.3", online: true, userAgent: MAC_CHROME, path: "/app" });
    const m = webReportMailto(buildWebReport({ id: "rep_abcdef", note: "It broke", env }));
    expect(m.startsWith("mailto:support@tavix.dev?subject=")).toBe(true);
    expect(decodeURIComponent(m.split("body=")[1])).toContain("Report: rep_abcdef");
  });
});

describe("report dialog requests", () => {
  it("is claimed only when the app actually shows the dialog", () => {
    const target = new EventTarget();
    let ready = false; let shown = 0;
    const off = handleReportRequests(() => { if (!ready) return false; shown++; return true; }, target);
    expect(requestReportDialog(target)).toBe(false);
    expect(shown).toBe(0);
    ready = true;
    expect(requestReportDialog(target)).toBe(true);
    expect(shown).toBe(1);
    off();
    expect(requestReportDialog(target)).toBe(false);
  });
});
