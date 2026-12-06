import { describe, expect, it } from "vitest";
import type { ToolCall } from "./activity";
import type { MemNode } from "./index";
import { localISODate, memoryToday, summarizeToday } from "./today";

const call = (name: string, args: Record<string, unknown> | null = {}): ToolCall =>
  ({ id: name + Math.random(), name, args, preview: null, status: "done", startedAt: 1, endedAt: 2, textOffset: 0 }) as ToolCall;

describe("summarizeToday (shared)", () => {
  const s = summarizeToday({
    since: 0, log: [], connections: [],
    chats: [
      { sessionId: "a", title: "Trip", lastAt: 100, calls: [call("web_search", { query: "flights" }), call("memory", { action: "add", content: "likes window seats" }), call("_thinking"), call("tool_search")] },
      { sessionId: "b", title: "Taxes", lastAt: 200, calls: [call("read_file", { path: "/Users/me/taxes.pdf" })] },
      { sessionId: "c", title: "Hello", lastAt: 50, calls: [] },
    ],
  });
  it("lists the web and memory as used", () => {
    const ids = s.apps.map((a) => a.id);
    expect(ids).toContain("web");
    expect(ids).toContain("memory");
    expect(s.filesRead).toEqual([{ name: "taxes.pdf", chats: 1 }]);
  });
  it("does not list failed reads or writes, nor a stored file's raw id", () => {
    const failedCall = { ...call("file_inspect", { path: "/tmp/broken.pdf" }), status: "failed" } as ToolCall;
    const errored = { ...call("write_file", { path: "/tmp/out.txt" }), result: { ok: false, text: "Error: denied" } } as ToolCall;
    const t = summarizeToday({
      since: 0, log: [], connections: [],
      chats: [{ sessionId: "x", title: "Files", calls: [
        failedCall, errored,
        call("file_inspect", { path: "hermes-file:f_gltmugnhbi2g6lzonbi5" }),
        call("file_inspect", { path: "MEDIA: hermes-file:f_abcdefghijklmnopqrst", filename: "Lease.pdf" }),
        call("read_file", { path: "/Users/me/notes.md" }),
      ] }],
    });
    expect(t.filesRead).toEqual([{ name: "Lease.pdf", chats: 1 }, { name: "notes.md", chats: 1 }]);
    expect(t.filesChanged).toEqual([]);
  });
  it("counts visible steps per chat, newest first", () => {
    expect(s.chats.map((c) => [c.sessionId, c.steps])).toEqual([["b", 1], ["a", 2], ["c", 0]]);
    expect(s.chats[1]!.calls.map((c) => c.name)).toEqual(["web_search", "memory"]);
  });
});

describe("memoryToday", () => {
  const fact = (date: string, source: string) => ({ date, text: "x", source });
  const tree: MemNode[] = [{
    path: "me", name: "Me", summary: "", count: 3, facts: [fact("2026-10-29", "sess-1"), fact("2026-10-29", "user"), fact("2026-10-28", "sess-0")],
    children: [{ path: "me/food", name: "Food", summary: "", count: 2, facts: [fact("2026-10-29", "import"), fact("2026-10-29", "")], children: [] }],
  }];
  it("splits what Vixi learned from what you added, today only", () => {
    expect(memoryToday(tree, "2026-10-29")).toEqual({ learned: 2, added: 1 });
    expect(memoryToday([], "2026-10-29")).toEqual({ learned: 0, added: 0 });
  });
  it("uses the local date", () => {
    expect(localISODate(new Date(2026, 0, 5, 23, 30).getTime())).toBe("2026-01-05");
  });
});
