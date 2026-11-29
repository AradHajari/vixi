import { describe, expect, it } from "vitest";
import { deleteAccountError, emailConfirms } from "./account";

describe("account deletion helpers", () => {
  it("requires the exact email, ignoring case and spaces", () => {
    expect(emailConfirms(" Me@Example.com ", "me@example.com")).toBe(true);
    expect(emailConfirms("", "me@example.com")).toBe(false);
    expect(emailConfirms("other@example.com", "me@example.com")).toBe(false);
    expect(emailConfirms("me@example.com", null)).toBe(false);
  });
  it("explains a missing server route and passes other errors through", () => {
    expect(deleteAccountError({ status: 404, message: "Not found" })).toMatch(/isn't available/);
    expect(deleteAccountError(new Error("Type your account email to confirm."))).toBe("Type your account email to confirm.");
    expect(deleteAccountError(null)).toMatch(/Couldn't delete/);
  });
});
