// The default coding engine must be connected (UX-CHAT-7): the pure check behind PATCH /v1/settings. No database.
import { describe, expect, it } from "vitest";
import { HttpError } from "../src/lib/errors";
import { engineChoiceError } from "../src/services/settings";

const states = (m: Record<string, string>) => (id: string) => m[id] ?? "not_connected";

describe("engineChoiceError", () => {
  it("allows clearing the default and leaving it out", () => {
    expect(engineChoiceError(null, states({}))).toBeNull();
    expect(engineChoiceError(undefined, states({}))).toBeNull();
  });
  it("allows a connected engine, and one that needs attention", () => {
    expect(engineChoiceError("codex", states({ codex: "connected" }))).toBeNull();
    expect(engineChoiceError("claude_code", states({ claude_code: "needs_attention" }))).toBeNull();
  });
  it("refuses an engine that is not connected (or still connecting)", () => {
    for (const [engine, st] of [["codex", "not_connected"], ["claude_code", "connecting"], ["codex", "error"]] as const) {
      const e = engineChoiceError(engine, states({ [engine]: st }));
      expect(e).toBeInstanceOf(HttpError);
      expect(e).toMatchObject({ status: 400, code: "engine_not_connected", details: { engine } });
    }
    expect(engineChoiceError("claude_code", states({ codex: "connected" }))?.message).toBe("Connect Claude Code first, then choose it as your default.");
  });
  it("leaves a value that is not an engine to the schema check", () => {
    expect(engineChoiceError("gpt", states({}))).toBeNull();
  });
});
