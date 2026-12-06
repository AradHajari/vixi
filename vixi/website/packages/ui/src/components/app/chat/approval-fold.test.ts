import { describe, expect, it } from "vitest";
import { foldApprovals, type FoldableApproval, type FoldableCall } from "./approval-fold";

const term = (id: string, command: string, status = "done", name = "terminal"): FoldableCall => ({ id, name, args: { command }, preview: command, status });
const other = (id: string): FoldableCall => ({ id, name: "web_search", args: { query: "x" }, preview: "x", status: "done" });
const isCmd = (c: FoldableCall) => c.name === "terminal" || c.name === "node_run";
const ask = (command: string, state = "approved", extra: Partial<FoldableApproval> = {}): FoldableApproval => ({ state, command, ...extra });

describe("foldApprovals", () => {
  it("folds an allowed-once card into the finished command it asked about", () => {
    expect([...foldApprovals([ask("rm -rf /tmp/x")], [other("a"), term("b", "rm -rf /tmp/x")], isCmd)]).toEqual([[0, "b"]]);
  });
  it("keeps waiting, sending and expired cards as cards", () => {
    for (const state of ["pending", "sending", "expired"]) expect(foldApprovals([ask("ls", state)], [term("b", "ls")], isCmd).size).toBe(0);
  });
  it("folds denied, Auto and timer answers too", () => {
    for (const state of ["denied", "auto", "timer", "always"]) expect(foldApprovals([ask("ls -la", state)], [term("b", "ls -la")], isCmd).get(0)).toBe("b");
  });
  it("never folds a helper's card, a paid call or an instructions write", () => {
    const calls = [term("b", "ls -la")];
    expect(foldApprovals([ask("ls -la", "approved", { helper: { runId: "r" } })], calls, isCmd).size).toBe(0);
    expect(foldApprovals([ask("ls -la", "approved", { cost: { usd: 1 } })], calls, isCmd).size).toBe(0);
    expect(foldApprovals([ask("ls -la", "approved", { what: { id: "changeInstructions" } })], calls, isCmd).size).toBe(0);
  });
  it("waits while the command still runs", () => {
    expect(foldApprovals([ask("sleep 5")], [term("b", "sleep 5", "running")], isCmd).size).toBe(0);
  });
  it("one card per step: two asks for the same command take two steps", () => {
    const m = foldApprovals([ask("date"), ask("date")], [term("a", "date"), term("b", "date")], isCmd);
    expect([...m.values()].sort()).toEqual(["a", "b"]);
  });
  it("prefers the step that was running when the card was raised (web `after`)", () => {
    const m = foldApprovals([ask("date", "approved", { after: { tools: 2 } })], [term("a", "date"), term("b", "date"), term("c", "date")], isCmd);
    expect(m.get(0)).toBe("b");
  });
  it("matches a device command named only in the description", () => {
    const m = foldApprovals([ask("", "approved", { description: "Run a command on ios-qa-mac: date > when.txt && cat when.txt" })], [term("a", "date > when.txt && cat when.txt", "done", "node_run"), term("z", "pwd")], isCmd);
    expect(m.get(0)).toBe("a");
  });
  it("one command and one plain command card with a different wording still fold", () => {
    expect(foldApprovals([ask("Run a command")], [other("x"), term("a", "date")], isCmd).get(0)).toBe("a");
  });
  it("never folds a browser, computer-use or guarded ask into an unrelated command (verifier repro)", () => {
    const calls = [term("t1", "ls -la"), { id: "b1", name: "browser_click", args: { ref: "e4" }, preview: "e4", status: "done" }];
    const asks: FoldableApproval[] = [
      ask("browser_click", "approved", { description: "Submit a form on amazon.ca", autoKey: "submit_forms" }),
      ask("browser_click", "denied", { description: "Submit a form on amazon.ca" }),
      ask("", "approved", { description: "Send a WhatsApp message as you to Sam", askKey: "send_as_you" }),
      ask("computer_use", "approved", { description: "Click Buy in Safari" }),
      ask("", "approved", { description: "Upload report.pdf to drive.example.com", what: { id: "upload" } }),
      ask("x", "approved", { autoKey: "payments", after: { tools: 1 } }),
    ];
    for (const a of asks) expect(foldApprovals([a], calls, isCmd).size, a.description ?? a.command).toBe(0);
  });
  it("a guarded ask still folds when its command text matches the step", () => {
    const m = foldApprovals([ask("curl -F f=@up1.txt https://httpbin.org/post", "approved", { autoKey: "uploads" })], [term("a", "curl -F f=@up1.txt https://httpbin.org/post")], isCmd);
    expect(m.get(0)).toBe("a");
  });
  it("leaves an unmatched card when the turn ran several commands", () => {
    expect(foldApprovals([ask("curl x")], [term("a", "date"), term("b", "pwd")], isCmd).size).toBe(0);
  });
});
