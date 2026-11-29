import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const extAgent = resolve(__dirname, "../src/page/agent.js");
const nodeAgent = resolve(__dirname, "../../../python/hermes_node/src/hermes_node/tools/page_agent.js");

const sha256 = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

describe("page agent single-source parity", () => {
  it("keeps apps/browser-extension/src/page/agent.js and python/hermes_node page_agent.js byte-identical", () => {
    expect(existsSync(extAgent)).toBe(true);
    expect(existsSync(nodeAgent)).toBe(true);
    expect(sha256(nodeAgent)).toBe(sha256(extAgent));
  });

  it("documents the canonical source header in agent.js", () => {
    const src = readFileSync(extAgent, "utf8");
    expect(src.length).toBeGreaterThan(10_000);
    expect(src).toContain("__hermesAgent");
  });
});
