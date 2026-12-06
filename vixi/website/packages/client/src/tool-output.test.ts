// sf3-hist: history rows carry tool-output previews (instance sidecar tool_preview.py); the whole output is one read away.
import { describe, expect, it } from "vitest";
import { attachResults, deviceKeyFromSeed, HermesClient, memoryStore, partialOf, type ToolCall } from "./index";

function client(seen: string[], respond: (url: string) => Response) {
  return new HermesClient({
    apiUrl: "https://api", edgeUrl: "https://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)),
    device: { name: "t", platform: "web" },
    fetch: (async (url: string) => { seen.push(url); return respond(url); }) as unknown as typeof fetch,
  });
}
const call = (callId: string): ToolCall => ({ id: "t1", callId, name: "terminal", args: { command: "ls" }, preview: null, status: "running", startedAt: 1, endedAt: null, textOffset: 0 });

describe("tool output previews", () => {
  it("a previewed row's result says where its whole output is; a whole row's does not", () => {
    const rows = [
      { id: 1, session_id: "s1", role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "terminal", arguments: "{}" } }, { id: "c2", function: { name: "terminal", arguments: "{}" } }] },
      { id: 2, session_id: "s1", role: "tool", tool_call_id: "c1", content: '{"output":"a\\n","exit_code":0}', vixi_output: { bytes: 48_000, truncated: true } },
      { id: 3, session_id: "s1", role: "tool", tool_call_id: "c2", content: "small" },
    ];
    const [a, b] = attachResults([call("c1"), { ...call("c2"), id: "t2" }], rows);
    expect(a!.result?.partial).toEqual({ sessionId: "s1", messageId: "2", bytes: 48_000 });
    expect(a!.result?.json).toEqual({ output: "a\n", exit_code: 0 });   // the preview still renders as before
    expect(b!.result?.partial).toBeUndefined();
    expect(partialOf({ id: 4, role: "tool", content: "x", vixi_output: { bytes: 9, truncated: true } })).toBeNull();   // no session_id
  });

  it("toolOutput reads the stored row once and parses it; a failed read is retried", async () => {
    const seen: string[] = [];
    let fail = true;
    const c = client(seen, (url) => {
      if (url.includes("/tool-output/9") && fail) { fail = false; return new Response(JSON.stringify({ error: { code: "x", message: "x" } }), { status: 500 }); }
      return new Response(JSON.stringify({ id: 9, session_id: "s 1", content: '{"output":"whole\\n","exit_code":0}', bytes: 30 }));
    });
    const ref = { sessionId: "s 1", messageId: "9" };
    await expect(c.toolOutput(ref)).rejects.toBeTruthy();
    const r = await c.toolOutput(ref);
    expect(r.json).toEqual({ output: "whole\n", exit_code: 0 });
    await c.toolOutput(ref);
    expect(seen.filter((u) => u.includes("tool-output")).length).toBe(2);
    expect(seen.at(-1)).toBe("https://edge/u/hermes-cloud/sessions/s%201/tool-output/9");
  });
});
