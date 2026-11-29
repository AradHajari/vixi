import { describe, expect, it } from "vitest";
import { ApprovalAnnotator } from "../src/sse-approval.ts";

const frame = (event: string, o: object) => `event: ${event}\ndata: ${JSON.stringify(o)}\n\n`;
const run = (chunks: string[]) => { const a = new ApprovalAnnotator(); return Buffer.concat([...chunks.flatMap((c) => a.push(Buffer.from(c))), ...a.flush()]).toString(); };
const approvals = (s: string) => s.split("\n\n").filter((f) => f.includes("event: approval.request")).map((f) => JSON.parse(f.split("\ndata: ")[1]!));

describe("approval sensitivity on the chat stream", () => {
  const delta = frame("assistant.delta", { delta: "hi" });
  const rm = frame("approval.request", { run_id: "r", request_id: "q", command: "rm -rf ./build", description: "recursive delete", pattern_key: "recursive delete" });
  const ls = frame("approval.request", { run_id: "r", request_id: "q2", command: "ls", description: "list" });

  it("adds sensitive + kind to approval.request and leaves other frames byte-identical", () => {
    const out = run([delta + rm + ls + delta]);
    expect(out.startsWith(delta)).toBe(true);
    expect(out.endsWith(delta)).toBe(true);
    const [a, b] = approvals(out);
    expect(a).toMatchObject({ run_id: "r", command: "rm -rf ./build", sensitive: true, kind: "deletion" });
    expect(b).toMatchObject({ run_id: "r", sensitive: false });
    expect(b.kind).toBeUndefined();
  });
  it("shapes plugin cards: the real command, the Auto key, no permanent always", () => {
    const card = frame("approval.request", {
      run_id: "r", command: "<terminal> (plugin approval rule)", pattern_key: "plugin_rule:vixi_ask:destructive:terminal",
      description: "Delete ~/qa/victim and everything in it. Not allowed in Auto yet.\n$ rm -rf ~/qa/victim", choices: ["once", "session", "always", "deny"],
    });
    const [a] = approvals(run([card]));
    expect(a).toMatchObject({ command: "rm -rf ~/qa/victim", auto_key: "destructive", choices: ["once", "deny"], sensitive: true });
    expect(a.description).toBe("Delete ~/qa/victim and everything in it.") // the card shows its own Auto note;
  });
  it("shapes the session authority's card: no pattern_key, the Auto key rides in the description", () => {
    const card = frame("approval.request", {
      run_id: "r", request_id: "q", execution_generation: 1, command: "<terminal> (plugin approval rule)", allow_session: true,
      allow_permanent: true, description: "[[vixi-ask:install]]\nInstall cowsay from pip. Not allowed in Auto yet.\n$ pip install --user cowsay==6.1",
      choices: ["once", "session", "always", "deny"],
    });
    const [a] = approvals(run([card]));
    expect(a).toMatchObject({ command: "pip install --user cowsay==6.1", auto_key: "install", ask_key: "install", choices: ["once", "session", "deny"], execution_generation: 1 });
    expect(a.description).toBe("Install cowsay from pip.");
  });
  it("handles a frame split across chunks at any byte, and CRLF framing", () => {
    for (let i = 1; i < rm.length; i += 7) expect(approvals(run([rm.slice(0, i), rm.slice(i)]))[0]).toMatchObject({ sensitive: true });
    expect(approvals(run([rm.replace(/\n/g, "\r\n")]))[0]).toMatchObject({ sensitive: true, kind: "deletion" });
  });
  it("keeps a producer's own decision, ignores bad JSON, forwards untouched text and flushes a trailing partial frame", () => {
    const own = frame("approval.request", { run_id: "r", command: "rm x", sensitive: false });
    expect(approvals(run([own]))[0]).toMatchObject({ sensitive: false });   // not flipped; only the headline is added
    // A producer's own `sensitive` is kept, and the rest is still shaped (choices, headline).
    const mine = approvals(run([frame("approval.request", { run_id: "r", command: "rm -rf ~/x", description: "recursive delete", sensitive: true, choices: ["once", "session", "always", "deny"] })]))[0];
    expect(mine).toMatchObject({ sensitive: true, choices: ["once", "deny"], what: { id: "deleteAt", target: "~/x" } });
    const bad = "event: approval.request\ndata: {nope\n\n";
    expect(run([bad])).toBe(bad);
    expect(run([delta, "event: x\nda"])).toBe(delta + "event: x\nda");
    expect(run([": ping\n\n"])).toBe(": ping\n\n");
  });
});
