import { describe, expect, it } from "vitest";
import { createSseParser, type SseEvent } from "./sse";

describe("createSseParser", () => {
  it("dispatches complete events and drops one the stream cut off", () => {
    const got: SseEvent[] = [];
    const p = createSseParser((e) => got.push(e));
    p.push("id: 56\ndata: {\"a\":1}\n\nid: 57\ndata: {\"a\":");
    p.end();
    expect(got).toEqual([{ event: "message", data: "{\"a\":1}", id: "56" }]);
  });
});
