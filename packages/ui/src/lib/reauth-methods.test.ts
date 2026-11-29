import { HermesApiError } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { hasInPlaceMethod, reauthMethodsOf } from "./reauth-methods";

const reauth = (details?: Record<string, unknown>) => Object.assign(new HermesApiError(403, "reauth_required", "x"), details ? { details } : {});

describe("reauth methods", () => {
  it("reads details.methods of a reauth_required, an empty list when the server names none, null for other errors", () => {
    expect(reauthMethodsOf(reauth({ methods: ["password", "email_code", 7] }))).toEqual(["password", "email_code"]);
    expect(reauthMethodsOf(reauth())).toEqual([]);
    expect(reauthMethodsOf(new HermesApiError(403, "forbidden", "x"))).toBeNull();
    expect(reauthMethodsOf(new Error("x"))).toBeNull();
    const fromBody = new HermesApiError(403, "reauth_required", "x"); fromBody.body = { error: { details: { methods: ["google"] } } };
    expect(reauthMethodsOf(fromBody)).toEqual(["google"]);
  });
  it("only password, email_code and google confirm in place (a passkey alone, or nothing, means sign in again)", () => {
    expect(hasInPlaceMethod(["passkey"])).toBe(false);
    expect(hasInPlaceMethod([])).toBe(false);
    expect(hasInPlaceMethod(undefined)).toBe(false);
    expect(hasInPlaceMethod(["passkey", "email_code"])).toBe(true);
    expect(hasInPlaceMethod(["google"])).toBe(true);
  });
});
