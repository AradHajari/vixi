import { afterEach, describe, expect, it, vi } from "vitest";
import { ciStatus, parseRepoUrl, repoRef } from "../src/services/github";

afterEach(() => vi.unstubAllGlobals());
describe("software factory GitHub", () => {
  it("parses github urls and refuses anything else", () => {
    expect(parseRepoUrl("https://github.com/o/r.git")).toEqual({ owner: "o", repo: "r" });
    expect(parseRepoUrl("o/r")).toEqual({ owner: "o", repo: "r" });
    expect(parseRepoUrl("https://evil.com/o/r")).toBeNull();
    expect(() => repoRef("o", "../x")).toThrow();
  });
  it("folds check runs and statuses into one verdict", async () => {
    vi.stubGlobal("fetch", async (u: string) => new Response(JSON.stringify(u.includes("check-runs")
      ? { check_runs: [{ name: "build", status: "completed", conclusion: "success", html_url: "u" }, { name: "lint", status: "in_progress" }] }
      : { state: "pending", statuses: [] }), { status: 200 }));
    const r = await ciStatus("t", "o", "r", "main");
    expect(r.state).toBe("pending");
    expect(r.checks).toHaveLength(2);
  });
});

describe("repoRef", () => {
  it("refuses . and .. as owner or repository (they would walk to another API path)", () => {
    expect(repoRef("octo", "hello.world")).toBe("/repos/octo/hello.world");
    for (const [o, r] of [["..", "x"], ["octo", ".."], ["octo", "."]]) expect(() => repoRef(o!, r!)).toThrow(/valid repository/);
  });
});
