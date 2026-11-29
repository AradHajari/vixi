import { describe, expect, it } from "vitest";
import { delegationOfCard, emptyCoderView, ghRepoOf, reduceCoder } from "./factory";

describe("factory glue", () => {
  it("maps the delegation card, blocked and finished", () => {
    const done = delegationOfCard({ card: "delegation", agent: "claude_code", why: "refactor", outcome: "completed", cost_usd: 0.071, worktree: "/r/.vixi-worktrees/x", branch: "vixi/x", result: "ok" }, "Do it");
    expect(done).toMatchObject({ agent: "claude-code", status: "done", cost: "$0.07", task: "Do it", branch: "vixi/x" });
    const blocked = delegationOfCard({ card: "delegation", agent: "codex", why: "x", outcome: "blocked", result: "Codex is off in this project", cost_note: "not reported" });
    expect(blocked).toMatchObject({ status: "failed", why: "Codex is off in this project", cost: "not reported" });
  });
  it("folds coder events into steps, diffs, approvals and cost", () => {
    let v = emptyCoderView("claude-code");
    for (const e of [
      { type: "run.started", run_id: "r1" }, { type: "tool.started", id: "t", title: "Edit app.py", kind: "edit" },
      { type: "approval.request", id: "a", title: "Edit wants to run", detail: "app.py", tool: "Edit" },
      { type: "approval.resolved", id: "a", decision: "allow_once" }, { type: "diff", id: "t", path: "/r/app.py", unified: "@@", additions: 1, deletions: 1 },
      { type: "tool.finished", id: "t", ok: true }, { type: "usage", cost_usd: 0.05 }, { type: "usage", cost_usd: 0.02 }, { type: "message", text: "Done" }, { type: "run.finished", outcome: "completed" },
    ] as never[]) v = reduceCoder(v, e);
    expect(v).toMatchObject({ runId: "r1", state: "done", message: "Done", outcome: "completed" });
    expect(v.steps[0]).toMatchObject({ status: "ok", kind: "edit" });
    expect(v.approvals[0]!.answered).toBe("once");
    expect(v.cost).toBeCloseTo(0.07);
    expect(v.diffs).toHaveLength(1);
  });
  it("reads owner and repo from github urls only", () => {
    expect(ghRepoOf("https://github.com/acme/widgets.git")).toEqual({ owner: "acme", repo: "widgets" });
    expect(ghRepoOf("https://example.com/a/b")).toBeNull();
  });
});
