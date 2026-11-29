import { describe, expect, it } from "vitest";
import { HermesApiError, changeActionResult, changeTotals, realChanges, changesByTurn, diffLines, pairChanges, type ChangeRecord, type SessionMessage } from "./index";

const T = 1_793_287_308_000;
const rec = (o: Partial<ChangeRecord>): ChangeRecord => ({
  id: "c1", userText: "add a toggle", startedAt: T, endedAt: T + 9000, state: "applied", undoable: true, truncated: false,
  files: [{ path: "a.ts", status: "modified", added: 12, removed: 3, binary: false }, { path: "b.ts", status: "added", added: 4, removed: 0, binary: false }], ...o,
});
const user = (content: unknown, at: number): SessionMessage => ({ role: "user", content, timestamp: at / 1000 });

describe("change records", () => {
  it("pairs records with their prompt by text and nearest start, ignoring unmatched ones", () => {
    const msgs: SessionMessage[] = [
      user("add a toggle", T - 60_000), { role: "assistant", content: "x" },
      user(" add  a\ntoggle", T), { role: "assistant", content: "y" },
      user("ls", T + 1000),
    ];
    const m = pairChanges(msgs, [rec({}), rec({ id: "c2", userText: "never" }), rec({ id: "c3", startedAt: T + 30 * 60_000 })]);
    expect([...m.entries()].map(([i, c]) => [i, c.id])).toEqual([[2, "c1"]]);
  });

  it("changesByTurn keys records by the assistant turn after the prompt", () => {
    const items = [
      { id: "u1", role: "user", text: "add a toggle", at: T },
      { id: "a1", role: "assistant" },
      { id: "u2", role: "user", text: "ls", at: T + 1000 },
    ];
    const m = changesByTurn(items, [rec({}), rec({ id: "c2", userText: "ls", startedAt: T + 1000 })], (x) => ({ text: x.text ?? "", at: x.at }));
    expect([...m.entries()].map(([k, c]) => [k, c.id])).toEqual([["a1", "c1"]]); // "ls" has no reply yet: no card
  });

  it("types 409s and totals", () => {
    const e = new HermesApiError(409, "conflict", "later changes");
    e.body = { error: { code: "conflict", later: ["c2", "c3"], files: ["a.ts"] } };
    expect(changeActionResult(e, "undone")).toMatchObject({ ok: false, code: "conflict", later: ["c2", "c3"] });
    expect(changeActionResult(new HermesApiError(409, "busy", "b"), "undone")).toMatchObject({ code: "busy" });
    expect(changeActionResult({ ok: true, redone: ["c1"], files: ["a.ts"] }, "redone")).toEqual({ ok: true, ids: ["c1"], files: ["a.ts"] });
    expect(changeTotals(rec({}))).toEqual({ files: 2, added: 16, removed: 3 });
    expect(diffLines("--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n c\n").map((l) => l.kind)).toEqual(["hunk", "del", "add", "ctx"]);
  });
});

describe("realChanges", () => {
  const f = (path: string, o: Partial<{ added: number; removed: number; binary: boolean; status: "added" | "modified" | "deleted" }> = {}) => ({ path, status: "added" as const, added: 5, removed: 0, binary: false, ...o });
  it("keeps real edits, drops scratch, binaries and empty diffs", () => {
    const kept = realChanges([f("src/a.py"), f("tmp/x.py"), f("workspaces/outputs/r.pdf", { added: 0 }), f("a.png", { binary: true }), f("b.txt", { added: 0 }), f("old.py", { added: 0, status: "deleted", removed: 3 })]);
    expect(kept.map((x) => x.path)).toEqual(["src/a.py", "old.py"]);
  });
});
