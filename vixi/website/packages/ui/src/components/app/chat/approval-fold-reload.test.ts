// S2 after a reload: the chat comes back from the stored messages plus the instance's approval journal
// (GET sessions/:id/approvals → withStoredApprovals), the same path chat.tsx takes. An answered command card must fold into
// its terminal step there too (never render as a card), while a helper's card and a browser ask stay cards.
import { describe, expect, it } from "vitest";
import { storedApprovals, type SessionMessage } from "@hermes/client";
import { fromHistory, withStoredApprovals } from "../../../lib/chat";
import { foldApprovals } from "./approval-fold";
import { isTerminalCall } from "./tools";

const T = 1795200000;
const call = (id: string, name: string, args: Record<string, unknown>) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const turn = (calls: ReturnType<typeof call>[], words: string): SessionMessage[] => [
  { id: 1, role: "user", content: "Clean the build folder", timestamp: T },
  { id: 2, role: "assistant", content: "", tool_calls: calls, timestamp: T + 2 },
  ...calls.map((c, i) => ({ id: 3 + i, role: "tool" as const, tool_call_id: c.id, content: "{\"output\":\"\"}", timestamp: T + 3 + i })),
  { id: 9, role: "assistant", content: words, finish_reason: "stop", timestamp: T + 9 },
];
const reload = (stored: SessionMessage[], journal: unknown[]) => {
  const ms = withStoredApprovals(fromHistory(stored), storedApprovals(journal));
  const m = ms.find((x) => x.role === "assistant" && x.approvals?.length)!;
  return { m, folded: foldApprovals(m.approvals ?? [], m.tools, isTerminalCall) };
};

describe("S2 after a reload (stored messages + approval journal)", () => {
  it("an allowed-once command card comes back folded into its terminal step", () => {
    const stored = turn([call("c1", "terminal", { command: "rm -rf ./build" })], "Done: I deleted ./build.");
    const { m, folded } = reload(stored, [{ card: { run_id: "r1", request_id: "q1", command: "rm -rf ./build", description: "recursive delete" }, at: T + 4, answer: { choice: "once" }, expired: false }]);
    expect(m.approvals!.map((a) => a.state)).toEqual(["approved"]);
    expect([...folded]).toEqual([[0, m.tools.find((c) => c.name === "terminal")!.id]]);
  });
  it("the owner's case: a node_run on a Mac named only in the description (\"Run a command on ios-qa-mac: …\")", () => {
    const stored = turn([call("c1", "node_run", { node: "ios-qa-mac", command: "date > when.txt && cat when.txt" })], "Saved the time to when.txt.");
    const { m, folded } = reload(stored, [{ card: { run_id: "r1", request_id: "q1", command: "", description: "Run a command on ios-qa-mac: date > when.txt && cat when.txt" }, at: T + 4, answer: { choice: "once" }, expired: false }]);
    expect(isTerminalCall(m.tools[0]!)).toBe(true);
    expect(folded.get(0)).toBe(m.tools[0]!.id);
  });
  it("a denied card folds too (the terminal card shows its own Denied)", () => {
    const stored = turn([call("c1", "terminal", { command: "rm -rf ./build" })], "I did not delete it.");
    const { folded } = reload(stored, [{ card: { run_id: "r1", request_id: "q1", command: "rm -rf ./build", description: "recursive delete" }, at: T + 4, answer: { choice: "deny" }, expired: false }]);
    expect(folded.size).toBe(1);
  });
  it("an expired card and a helper's card stay cards", () => {
    const stored = turn([call("c1", "terminal", { command: "rm -rf ./build" })], "Done.");
    expect(reload(stored, [{ card: { run_id: "r1", request_id: "q1", command: "rm -rf ./build" }, at: T + 4, answer: null, expired: true }]).folded.size).toBe(0);
    const helper = { run_id: "r1", request_id: "q2", command: "rm -rf ./build", description: "Helper “Tidy”: recursive delete", swarm: { run_id: "s", member_id: "sa-1", goal: "Tidy" } };
    expect(reload(stored, [{ card: helper, at: T + 4, answer: { choice: "once" }, expired: false }]).folded.size).toBe(0);
  });
  it("a browser ask in a turn that also ran one command stays a card (no misfold onto the command)", () => {
    const stored = turn([call("c1", "terminal", { command: "ls -la" }), call("c2", "browser_click", { ref: "e4" })], "Submitted.");
    const { folded } = reload(stored, [{ card: { run_id: "r1", request_id: "q1", command: "browser_click", description: "Submit a form on amazon.ca", auto_key: "submit_forms" }, at: T + 5, answer: { choice: "once" }, expired: false }]);
    expect(folded.size).toBe(0);
  });
});
