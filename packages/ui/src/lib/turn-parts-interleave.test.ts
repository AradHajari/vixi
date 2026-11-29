// Owner 2026-11-27 (sf2): narration Vixi writes between tool calls shows in order between the tool groups, like Claude Code;
// consecutive calls with no text between them are ONE group; any text breaks the group.
import { describe, expect, it } from "vitest";
import type { ToolCall } from "@hermes/client";
import { turnParts } from "./chat";

const call = (id: string, textOffset: number): ToolCall => ({ id, name: "terminal", args: { command: id }, preview: null, status: "done", startedAt: 1, endedAt: 2, textOffset });
const shape = (p: ReturnType<typeof turnParts>) => p.map((x) => (x.kind === "text" ? `T:${x.text.trim()}` : x.kind === "tools" ? `G:${x.calls.map((c) => c.id).join(",")}` : "other"));

describe("turnParts: narration interleaved with tool groups", () => {
  it("text, group, text, group, answer in the order they happened", () => {
    const a = "I'll check what's published.";
    const b = "\n\nNow the download server.";
    const c = "\n\nNo, not all fixes are out.";
    const content = a + b + c;
    const tools = [call("t1", a.length), call("t2", a.length), call("t3", a.length), call("t4", (a + b).length), call("t5", (a + b).length)];
    expect(shape(turnParts({ content, tools }))).toEqual([
      "T:I'll check what's published.", "G:t1,t2,t3", "T:Now the download server.", "G:t4,t5", "T:No, not all fixes are out.",
    ]);
  });
  it("calls with no text between them are one group however many there are", () => {
    const tools = Array.from({ length: 222 }, (_, i) => call(`t${i}`, 0));
    const p = turnParts({ content: "", tools });
    expect(p).toHaveLength(1);
    expect(p[0]!.kind === "tools" && p[0]!.calls.length).toBe(222);
  });
  it("whitespace between calls does not break a group; words do", () => {
    const tools = [call("a", 0), call("b", 2), call("c", 7)];
    expect(shape(turnParts({ content: "\n\nok.\n\nDone", tools }))).toEqual(["G:a,b", "T:ok.", "G:c", "T:Done"]);
  });
  it("group keys stay stable while more calls join the running group (no remount per stream chunk)", () => {
    const one = turnParts({ content: "Go.", tools: [call("a", 3)] });
    const two = turnParts({ content: "Go.", tools: [call("a", 3), call("b", 3)] });
    expect(one[1]!.key).toBe(two[1]!.key);
  });
});
