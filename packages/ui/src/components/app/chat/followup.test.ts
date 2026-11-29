import { describe, expect, it } from "vitest";
import { buildFollowUpContext, cleanFollowUp } from "./followup";
import type { UiMessage } from "../../../lib/chat";

const msg = (id: string, role: "user" | "assistant", content: string, status: UiMessage["status"] = "done"): UiMessage => ({
  id, role, content, tools: [], status,
});

describe("follow-up prompt suggestion helpers", () => {
  it("returns null while empty, when last message is user, or while streaming", () => {
    expect(buildFollowUpContext([])).toBeNull();
    expect(buildFollowUpContext([msg("u1", "user", "hi")])).toBeNull();
    expect(buildFollowUpContext([msg("u1", "user", "hi"), msg("a1", "assistant", "working", "streaming")])).toBeNull();
  });

  it("builds bounded context from the last completed exchange", () => {
    const ctx = buildFollowUpContext([
      msg("u1", "user", "Fix the terminal UI"),
      msg("a1", "assistant", "Fixed the terminal card CSS and pushed the commit."),
    ]);
    expect(ctx).not.toBeNull();
    expect(ctx!.text).toContain("User: Fix the terminal UI");
    expect(ctx!.text).toContain("Assistant: Fixed the terminal card CSS");
  });

  it("cleans quotes, bullets, newlines and rejects tiny junk", () => {
    expect(cleanFollowUp('  - "Ship these fixes to production?"\nExtra line')).toBe("Ship these fixes to production?");
    expect(cleanFollowUp("ok")).toBeNull();
    expect(cleanFollowUp("")).toBeNull();
    expect(cleanFollowUp("a".repeat(200))!.length).toBe(120);
  });
});
