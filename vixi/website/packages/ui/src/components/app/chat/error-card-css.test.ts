// The plan_limit stop card stacks its action under the words on a phone; other error cards keep their own width.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./chat.css", import.meta.url), "utf8");
const rule = (sel: string) => { const i = css.indexOf(`${sel} {`); expect(i).toBeGreaterThan(-1); return css.slice(i, css.indexOf("}", i)); };

describe("error card css", () => {
  it("a plain error card is not stretched and is not a container (short cards fit their words)", () => {
    const base = rule(".ct-error");
    expect(base).not.toMatch(/width: 100%/);
    expect(base).not.toMatch(/container-type/);
  });
  it("only the plan card is its own inline-size container and stacks at 440 px or less", () => {
    expect(rule(".ct-error.ct-error-plan")).toMatch(/container-type: inline-size/);
    const m = /@container \(max-width: (\d+)px\) \{([\s\S]*?)\n\}/.exec(css.slice(css.indexOf(".ct-error.ct-error-plan")));
    expect(Number(m?.[1])).toBe(440);
    expect(m?.[2]).toMatch(/\.ct-error-plan > p \{ flex: 1 1 calc\(100% - 30px\); \}/);
    expect(m?.[2]).toMatch(/\.ct-error-plan > \.btn \{ margin-inline-start: 30px; \}/);
  });
});
