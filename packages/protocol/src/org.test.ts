import { describe, expect, it } from "vitest";
import { domainTxtRecord, txtProvesDomain } from "./org.ts";

describe("domain TXT verification", () => {
  it("builds the record under the vixi-verify prefix", () => {
    expect(domainTxtRecord("abc")).toBe("vixi-verify=abc");
  });
  it("accepts the current and the legacy prefix, chunked or padded", () => {
    for (const r of [[["vixi-verify=abc"]], [["tavix-verify=abc"]], [["vixi-ver", "ify=abc"]], [[" vixi-verify=abc "]]]) {
      expect(txtProvesDomain(r, "abc")).toBe(true);
    }
  });
  it("rejects another token, an unknown prefix and no records", () => {
    expect(txtProvesDomain([["vixi-verify=abd"]], "abc")).toBe(false);
    expect(txtProvesDomain([["hermes-verify=abc"]], "abc")).toBe(false);
    expect(txtProvesDomain([], "abc")).toBe(false);
  });
});
