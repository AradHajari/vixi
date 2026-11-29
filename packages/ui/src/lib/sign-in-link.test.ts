import { describe, expect, it } from "vitest";
import { safeNext } from "./format";
import { signInHref } from "./sign-in-link";

describe("signInHref (QA #95)", () => {
  it("keeps the hash through sign-in: /app/settings#usage round-trips", () => {
    const href = signInHref({ pathname: "/app/settings", search: "", hash: "#usage" });
    expect(href).toBe("/signin?next=%2Fapp%2Fsettings%23usage");
    const next = new URL(href, "https://tavix.dev").searchParams.get("next");
    expect(safeNext(next)).toBe("/app/settings#usage");
  });
  it("keeps the query and the reason", () => {
    expect(signInHref({ pathname: "/app/work/join", search: "?token=a b", hash: "" }, "signed_out")).toBe("/signin?next=%2Fapp%2Fwork%2Fjoin%3Ftoken%3Da%20b&reason=signed_out");
    expect(signInHref({ pathname: null })).toBe("/signin?next=%2Fapp");
  });
});
