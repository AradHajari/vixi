import { HermesApiError } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { signInError } from "./signInError";

describe("signInError", () => {
  it("426 client_update_required asks for an update", () => {
    expect(signInError(new HermesApiError(426, "client_update_required", "Please update Vixi AI to sign in."))).toEqual({ text: "Please update Vixi AI to sign in.", update: true });
  });
  it("the SSO redirect text asks for an update too", () => {
    expect(signInError("Please update Vixi AI to sign in.").update).toBe(true);
  });
  it("other errors keep their copy", () => {
    expect(signInError(new HermesApiError(401, "unauthorized", "x"))).toEqual({ text: "Email or password is wrong.", update: false });
    expect(signInError(new Error("boom"))).toEqual({ text: "boom", update: false });
  });
});

describe("signInError wording", () => {
  const invalid = (message: string, fields?: string[]) => {
    const e = new HermesApiError(400, "invalid", message);
    if (fields) e.details = { fields: fields.map((path) => ({ path, code: "invalid_string" })) };
    return e;
  };
  it("never shows the schema text for invalid fields", () => {
    expect(signInError(invalid("email: Invalid email", ["email"])).text).toBe("Enter a full email address, like name@example.com.");
    expect(signInError(invalid("email: Invalid email")).text).toBe("Enter a full email address, like name@example.com.");
    expect(signInError(invalid("password: String must contain at least 8 character(s)"), { signup: true }).text).toBe("Use at least 8 characters for your password.");
    expect(signInError(invalid("code: Invalid")).text).toBe("Enter the 6-digit code from the email.");
    expect(signInError(invalid("device.sig: Required")).text).toBe("Check what you entered and try again.");
  });
  it("keeps a hand-written invalid reason as the server wrote it", () => {
    expect(signInError(invalid("This email address can't be used to sign up"), { signup: true }).text).toBe("This email address can't be used to sign up");
    expect(signInError(invalid("You need to confirm you are 16 or older to create an account"), { signup: true }).text).toBe("You need to confirm you are 16 or older to create an account");
  });
  it("maps the fixed unauthorized texts", () => {
    expect(signInError(new HermesApiError(401, "unauthorized", "Wrong code")).text).toBe("That code isn’t right. Check the latest email from Vixi AI.");
    expect(signInError(new HermesApiError(401, "unauthorized", "Code expired; request a new one")).text).toBe("That code has expired. Send a new code.");
    expect(signInError(new HermesApiError(401, "unauthorized", "Too many attempts; request a new code")).text).toBe("Too many tries. Send a new code.");
    expect(signInError(new HermesApiError(401, "unauthorized", "Wrong email or password")).text).toBe("Email or password is wrong.");
  });
  it("keeps the per-address code limit message, words the generic 429", () => {
    const limited = new HermesApiError(429, "rate_limited", "Too many codes were requested for this address.");
    limited.details = { retryAfterSec: 60 };
    expect(signInError(limited).text).toBe("Too many codes were requested for this address.");
    expect(signInError(new HermesApiError(429, "rate_limited", "Too many requests")).text).toBe("Too many tries. Wait a minute and try again.");
  });
});
