import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AssistantTurn } from "../components/app/chat/message";
import { Ctx } from "../components/app/workspace/context";
import { fromHistory } from "./chat";

// Tool rows read stored-file metadata through useApp(); this render has no AppRoot, so stub the metadata hooks.
vi.mock("../components/app/file-data", async (orig) => ({ ...(await orig<object>()), useFileMeta: () => null, useFileMetaState: () => ({ info: null, missing: false }) }));

describe("Thought block in the chat", () => {
  it("renders one collapsed Thought panel with all the reasoning, above the turn", () => {
    const [, turn] = fromHistory([
      { role: "user", content: "add" },
      { role: "assistant", content: "Opening Calculator.", reasoning: "Plan: open the app, then press the digits.", tool_calls: [{ id: "a", function: { name: "computer_use", arguments: "{\"action\":\"launch_app\"}" } }] },
      { role: "tool", tool_call_id: "a", content: "{}" },
      { role: "assistant", content: "It shows 1081." },
    ] as never);
    const html = renderToStaticMarkup(createElement(Ctx.Provider, { value: new Proxy({}, { get: () => () => {} }) as never }, createElement(AssistantTurn, { m: turn!, onAnswer: () => {}, onRetry: () => {}, canRetry: false })));
    expect(html).toContain('data-testid="thought"');
    expect(html).toContain("Plan: open the app, then press the digits.");
    expect(html.indexOf('data-testid="thought"')).toBeLessThan(html.indexOf("Opening Calculator."));
    expect(html).toContain('aria-expanded="false"');
  });
});
