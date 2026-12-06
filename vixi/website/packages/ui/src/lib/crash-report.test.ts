import { describe, expect, it } from "vitest";
import { buildCrashReport, crashMailto, crashNote, crashText, toError } from "./crash-report";

const env = { version: "0.9.1", shell: "desktop", platform: "desktop", path: "/app/devices/0f3c9a2b-1111-2222-3333-444455556666", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", locale: "en-US", online: true };

describe("crash report", () => {
  it("note: boundary + message first, then stack and component stack, without query strings", () => {
    const n = crashNote({
      boundary: "route:/app/devices", message: "Rendered more hooks than during the previous render.",
      stack: "Error: Rendered more hooks than during the previous render.\n    at useRef (tauri://localhost/assets/index-abc.js?v=1&token=sekret:12:34)\n    at NodeBanner (tauri://localhost/assets/index-abc.js:99:1)",
      componentStack: "\n    at NodeBanner\n    at Boundary",
    });
    expect(n.split("\n")[0]).toBe("Screen crashed (route:/app/devices): Rendered more hooks than during the previous render.");
    expect(n).toContain("Stack:\nat useRef (tauri://localhost/assets/index-abc.js:12:34)");
    expect(n).not.toContain("sekret");
    expect(n).toContain("Component stack:\nat NodeBanner\nat Boundary");
  });

  it("note fits the server's 2000 characters", () => {
    const stack = Array.from({ length: 20 }, (_, i) => `    at f${i} (${"x".repeat(200)}.js:1:1)`).join("\n");
    const n = crashNote({ boundary: "app", message: "boom", stack, componentStack: stack });
    expect(n.length).toBeLessThanOrEqual(2000);
    expect(n.startsWith("Screen crashed (app): boom")).toBe(true);
  });

  it("payload: the /v1/feedback problem shape with version, platform and a scrubbed screen", () => {
    const r = buildCrashReport({ crash: { boundary: "app", message: "boom" }, env, id: "rep_abcdef", now: 0 });
    expect(r.id).toBe("rep_abcdef");
    expect(r.payload).toMatchObject({ kind: "problem", at: "1970-01-01T00:00:00.000Z" });
    expect(r.payload.env).toMatchObject({ appVersion: "0.9.1", shell: "desktop", platform: "desktop", device: "Safari 18.1", osVersion: "macOS 10.15", screen: "/app/devices/:id", online: true });
    for (const v of Object.values(r.payload.env)) expect(typeof v !== "string" || v.length <= 200).toBe(true);
    expect(crashText(r)).toContain("App: Vixi AI 0.9.1 (desktop, desktop)");
    expect(crashMailto(r)).toMatch(/^mailto:support@tavix\.dev\?subject=Vixi%20AI%20crash%20report&body=/);
  });

  it("never carries a credential: message, frames, Copy details and the email are redacted (the server refuses them)", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlc2lnbmF0dXJl";
    const crash = {
      boundary: "app", message: `fetch failed: Authorization: Bearer abcdefgh12345678 token=plainsecret123 ${jwt}`,
      stack: `Error: x\n    at call (sk-live_ABCDEFGHIJKLMNOP:1:2)`, componentStack: "\n    at Devices",
    };
    const r = buildCrashReport({ crash, env, id: "rep_abcdef", now: 0 });
    const secret = /bearer\s+[a-z0-9._~+/=-]{8,}|eyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}|\bsk[-_][a-z0-9_-]{12,}/i; // feedback.ts SECRET_RE
    for (const out of [r.payload.note, crashText(r), decodeURIComponent(crashMailto(r))]) {
      expect(out).not.toMatch(secret);
      expect(out).not.toContain("plainsecret123");
      expect(out).not.toContain("abcdefgh12345678");
    }
    expect(r.payload.note).toContain("[hidden]");
    // A report built elsewhere (not through crashNote) is still redacted on the way to the clipboard.
    expect(crashText({ ...r, payload: { ...r.payload, note: "Bearer zzzzzzzzzzzzzzzz" } })).not.toMatch(secret);
  });

  it("toError keeps Errors and wraps anything else", () => {
    const e = new Error("x");
    expect(toError(e)).toBe(e);
    expect(toError("plain").message).toBe("plain");
    expect(toError({ a: 1 }).message).toBe('{"a":1}');
  });
});
