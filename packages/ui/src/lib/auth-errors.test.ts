import { HermesApiError } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { authErrorField, authErrorKey, isFullEmail } from "./auth-errors";

const api = (status: number, code: string, message: string, details?: Record<string, unknown>) => {
  const e = new HermesApiError(status, code, message);
  if (details) e.details = details;
  return e;
};
const signin = { mode: "signin" } as const;
const signup = { mode: "signup" } as const;

describe("isFullEmail", () => {
  it.each([
    ["a@example", false],
    ["a@example.com", true],
    ["a.b+c@sub.example.co.uk", true],
    [" A@B.IO ", true],
    ["a@b.c", false],
    ["user@bücher.de", true],
    ["user@xn--bcher-kva.de", true],
    ["name@localhost", false],
    ["a b@example.com", false],
    ["@example.com", false],
    ["", false],
    [`${"a".repeat(243)}@example.com`, false], // 255 characters
  ])("%s → %s", (s, ok) => expect(isFullEmail(s)).toBe(ok));
});

describe("authErrorKey", () => {
  it("maps invalid fields from details", () => {
    const f = (path: string) => api(400, "invalid", `${path}: x`, { fields: [{ path, code: "invalid_string" }] });
    expect(authErrorKey(f("email"), signup)).toBe("emailInvalid");
    expect(authErrorKey(f("password"), signup)).toBe("passwordShort");
    expect(authErrorKey(f("password"), signin)).toBe("wrongPassword");
    expect(authErrorKey(f("code"), signin)).toBe("codeFormat");
    expect(authErrorKey(f("name"), signup)).toBe("nameInvalid");
    expect(authErrorKey(f("device.sig"), signin)).toBe("checkFields");
  });
  it("keeps a hand-written invalid reason (no schema field) as the server wrote it", () => {
    expect(authErrorKey(api(400, "invalid", "This email address can't be used to sign up"), signup)).toBeNull();
    expect(authErrorKey(api(400, "invalid", "You need to confirm you are 16 or older to create an account"), signup)).toBeNull();
    expect(authErrorKey(api(400, "invalid", "Invalid request"), signin)).toBeNull();
  });
  it("falls back to the legacy 'path: message' text and picks the first field in form order", () => {
    expect(authErrorKey(api(400, "invalid", "email: Invalid email"), signup)).toBe("emailInvalid");
    expect(authErrorKey(api(400, "invalid", "password: String must contain at least 8 character(s); email: Invalid email"), signup)).toBe("emailInvalid");
    expect(authErrorKey(api(400, "invalid", "code: Invalid"), signin)).toBe("codeFormat");
  });
  it("maps the fixed unauthorized texts, and keeps unknown ones", () => {
    expect(authErrorKey(api(401, "unauthorized", "Wrong email or password"), signin)).toBe("wrongPassword");
    expect(authErrorKey(api(401, "unauthorized", "Wrong code"), signin)).toBe("codeWrong");
    expect(authErrorKey(api(401, "unauthorized", "Code expired; request a new one"), signin)).toBe("codeExpired");
    expect(authErrorKey(api(401, "unauthorized", "Too many attempts; request a new code"), signin)).toBe("codeAttempts");
    expect(authErrorKey(api(401, "unauthorized", "This account can't sign in"), signin)).toBeNull();
  });
  it("conflict and rate limits", () => {
    expect(authErrorKey(api(409, "conflict", "Email already registered"), signup)).toBe("emailTaken");
    expect(authErrorKey(api(429, "rate_limited", "Too many requests"), signin)).toBe("tooMany");
    expect(authErrorKey(api(429, "rate_limited", "Too many codes were requested", { retryAfterSec: 60 }), signin)).toBeNull();
  });
  it("leaves sso_required, 426 and network errors to errorMessage", () => {
    expect(authErrorKey(api(403, "sso_required", "Use SSO"), signin)).toBeNull();
    expect(authErrorKey(api(426, "client_update_required", "Please update Vixi AI to sign in."), signin)).toBeNull();
    expect(authErrorKey(new TypeError("Failed to fetch"), signin)).toBeNull();
  });
});

describe("authErrorField", () => {
  it("points each key at its input", () => {
    expect(authErrorField("emailInvalid")).toBe("email");
    expect(authErrorField("wrongPassword")).toBe("password");
    expect(authErrorField("passwordShort")).toBe("password");
    expect(authErrorField("codeExpired")).toBe("code");
    expect(authErrorField("nameInvalid")).toBe("name");
    expect(authErrorField("emailTaken")).toBeNull();
    expect(authErrorField(null)).toBeNull();
  });
});

describe("retryAfterSec / countdown (the sign-in code limit counts down)", async () => {
  const { retryAfterSec, countdown } = await import("./auth-errors");
  it("reads details.retryAfterSec of a 429, else Retry-After, else null", () => {
    expect(retryAfterSec(api(429, "rate_limited", "Too many codes were requested", { retryAfterSec: 299.2 }))).toBe(300);
    const h = new HermesApiError(429, "rate_limited", "Too many requests");
    h.retryAfterMs = 4500;
    expect(retryAfterSec(h)).toBe(5);
    expect(retryAfterSec(api(429, "rate_limited", "Too many requests"))).toBeNull();
    expect(retryAfterSec(api(401, "unauthorized", "Wrong code", { retryAfterSec: 60 }))).toBeNull();
    expect(retryAfterSec(new Error("x"))).toBeNull();
  });
  it("formats m:ss", () => {
    expect(countdown(65)).toBe("1:05");
    expect(countdown(9)).toBe("0:09");
    expect(countdown(-1)).toBe("0:00");
    expect(countdown(3600)).toBe("1:00:00");
    expect(countdown(4 * 3600 + 61)).toBe("4:01:01");
  });
});
