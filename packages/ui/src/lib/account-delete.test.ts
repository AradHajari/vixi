import { describe, expect, it } from "vitest";
import { deleteOutcome, DELETE_SUPPORT_COPY, emailMatches } from "./account-delete";

describe("account deletion", () => {
  it("confirms by typing the email, ignoring case and spaces", () => {
    expect(emailMatches(" Me@Example.com ", "me@example.com")).toBe(true);
    expect(emailMatches("", "")).toBe(false);
    expect(emailMatches("other@example.com", "me@example.com")).toBe(false);
  });
  it("falls back to support when the route is missing", () => {
    for (const status of [404, 405, 501]) expect(deleteOutcome({ status })).toEqual({ kind: "unsupported", message: DELETE_SUPPORT_COPY });
    expect(DELETE_SUPPORT_COPY).toContain("support@tavix.dev");
  });
  it("passes real errors through", () => {
    expect(deleteOutcome(Object.assign(new Error("Email doesn’t match"), { status: 400 }))).toEqual({ kind: "error", message: "Email doesn’t match" });
  });
});
