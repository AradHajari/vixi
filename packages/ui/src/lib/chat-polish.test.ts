import { describe, expect, it } from "vitest";
import { createSseParser, toChatEvent, type ChatEvent } from "@hermes/client";
import { applyChatEvent, type UiMessage } from "./chat";
import { messageHits } from "./chat-ui";

const blank = (): UiMessage => ({ id: "a", role: "assistant", content: "", tools: [], status: "streaming" });

describe("tool.progress on the running row", () => {
  it("shows percent + message from the real stream, keeps thinking deltas, and stops at completion", () => {
    const evs: ChatEvent[] = [];
    const p = createSseParser((e) => evs.push(toChatEvent(e)));
    p.push('event: tool.started\ndata: {"tool_name":"mcp_render_pages","tool_call_id":"c1"}\n\n');
    p.push('event: tool.progress\ndata: {"tool_name":"_reasoning","delta":"Thinking."}\n\n');
    p.push('event: tool.progress\ndata: {"tool_call_id":"c1","tool_name":"mcp_render_pages","progress":3,"total":10,"percent":30,"message":"Page 3 of 10"}\n\n');
    p.end();
    let m = evs.reduce((acc, e) => applyChatEvent(acc, e), blank());
    expect(m.tools[0]!.progress).toEqual({ percent: 30, message: "Page 3 of 10" });
    expect(m.thinking).toBe("Thinking.");
    // A progress event for an unknown or finished call changes nothing.
    expect(applyChatEvent(m, { type: "tool.progress", raw: { tool_call_id: "zz", percent: 50 } } as never)).toBe(m);
    m = applyChatEvent(m, { type: "tool.completed", name: "mcp_render_pages", raw: { tool_call_id: "c1" } } as never);
    expect(m.tools[0]!.status).toBe("done");
    expect(applyChatEvent(m, { type: "tool.progress", raw: { tool_call_id: "c1", percent: 90 } } as never)).toBe(m);
  });
});

describe("message search hits", () => {
  it("lists each chat once, minus the ones the title filter already shows", () => {
    const hits = [{ sessionId: "a" }, { sessionId: "b" }, { sessionId: "a" }, { sessionId: "c" }];
    expect(messageHits(hits, new Set(["b"]))).toEqual([{ sessionId: "a" }, { sessionId: "c" }]);
    expect(messageHits(hits, new Set(), new Set(["c"]))).toEqual([{ sessionId: "c" }]);
  });
});
