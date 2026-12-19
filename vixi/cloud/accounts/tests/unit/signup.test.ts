import { describe, expect, it } from "vitest";
import { signUpAllowed } from "@/lib/signup";

describe("sign-up allow list", () => {
  it("is open when unset or empty", () => {
    expect(signUpAllowed("anyone@example.com", undefined)).toBe(true);
    expect(signUpAllowed("anyone@example.com", " , ")).toBe(true);
  });

  it("admits listed addresses and domains only, case-insensitively", () => {
    const list = "Owner@Example.com, @team.example";
    expect(signUpAllowed("owner@example.com", list)).toBe(true);
    expect(signUpAllowed(" OWNER@EXAMPLE.COM ", list)).toBe(true);
    expect(signUpAllowed("bea@team.example", list)).toBe(true);
    expect(signUpAllowed("other@example.com", list)).toBe(false);
    expect(signUpAllowed("bea@evil-team.example", list)).toBe(false);
    expect(signUpAllowed("bea@sub.team.example", list)).toBe(false);
    expect(signUpAllowed("not-an-email", list)).toBe(false);
  });
});
