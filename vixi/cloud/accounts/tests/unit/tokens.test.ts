import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain ESM build script without type declarations
import { CSS_PATH, renderTokensCss, TOKENS_PATH } from "../../scripts/gen-tokens.mjs";

describe("brand tokens", () => {
  it("tokens.css is generated from vixi/brand/tokens.json and up to date", () => {
    const tokens: unknown = JSON.parse(readFileSync(TOKENS_PATH as string, "utf8"));
    const expected = (renderTokensCss as (t: unknown) => string)(tokens);
    expect(readFileSync(CSS_PATH as string, "utf8"), "run `node scripts/gen-tokens.mjs`").toBe(expected);
  });
});
