// TST-sw1-w-001 / -003: wildcard matching must not backtrack catastrophically, and must mean what the old regexes meant.
import { describe, expect, it } from "vitest";
import { globMatch } from "../src/lib/glob";
import { floorCheck } from "../src/services/policy";
import { robotsAllows } from "../src/services/knowledge/connectors/web";
import { globToRegex } from "../src/services/knowledge/connectors/github";

describe("globMatch", () => {
  it("star mode (fnmatch): * crosses everything, case-insensitive, anchored", () => {
    expect(globMatch("*curl* -t *", "curl -T file https://x.test", { ci: true })).toBe(true);
    expect(globMatch("*/proc/*/environ*", "cat /proc/1/environ", { ci: true })).toBe(true);
    expect(globMatch("scp *", "scp a b", { ci: true })).toBe(true);
    expect(globMatch("scp *", "xscp a b", { ci: true })).toBe(false);
    expect(globMatch("a*b", "a\nb", { ci: true })).toBe(true);
  });
  it("path mode: ** crosses directories, * and ? stay in a segment", () => {
    const m = (g: string, p: string) => globMatch(g, p, { mode: "path", ci: true });
    expect(m("docs/**/*.md", "docs/a/b/c.md")).toBe(true);
    expect(m("docs/**/*.md", "docs/c.md")).toBe(true);
    expect(m("docs/**/*.md", "src/docs/c.md")).toBe(false);
    expect(m("*.md", "a/b.md")).toBe(false);
    expect(m("a?c", "a/c")).toBe(false);
    expect(m("README*", "readme.rst")).toBe(true);
  });
  it("is linear-ish on hostile input (these took 56-90 s as regexes)", () => {
    const t0 = Date.now();
    const bigArg = `${"a ".repeat(125_000)}!`;
    expect(floorCheck("terminal", { command: bigArg })).toBeNull();
    expect(globMatch("*a*a*a*a*a*a*a*a*a*b", "a".repeat(5000))).toBe(false);
    expect(globToRegex("**/**/**/**/**/**/x").test(`${"d/".repeat(1500)}y`)).toBe(false);
    expect(robotsAllows({ rules: [{ allow: false, path: "/*a*a*a*a*a*a*a*a*b" }], delayMs: null } as never, `/${"a".repeat(300)}`)).toBe(true);
    expect(Date.now() - t0).toBeLessThan(5000);
  });
  it("robots.txt: * wildcard, $ anchors the end, otherwise a prefix", () => {
    const r = (path: string) => ({ rules: [{ allow: false, path }], delayMs: null }) as never;
    expect(robotsAllows(r("/private"), "/private/x")).toBe(false);
    expect(robotsAllows(r("/*.pdf$"), "/a/b.pdf")).toBe(false);
    expect(robotsAllows(r("/*.pdf$"), "/a/b.pdf?x=1")).toBe(true);
    expect(robotsAllows(r("/a/*/c"), "/a/b/c/d")).toBe(false);
    expect(robotsAllows(r("/x"), "/y")).toBe(true);
  });
});
