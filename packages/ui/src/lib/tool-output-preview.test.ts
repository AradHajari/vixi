// sf3-hist: a history tool row cut to a preview keeps where its whole output is, and its terminal card can unfold to it.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TerminalCard } from "../components/app/chat/terminal-card";
import { Ctx } from "../components/app/workspace/context";
import { fromHistory } from "./chat";

const rows = (tool: object) => [
  { id: 1, session_id: "s1", role: "user", content: "list it" },
  { id: 2, session_id: "s1", role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "terminal", arguments: '{"command":"cat big.log"}' } }] },
  { id: 3, session_id: "s1", role: "tool", tool_call_id: "c1", ...tool },
  { id: 4, session_id: "s1", role: "assistant", content: "Done." },
];
const card = (call: object) => renderToStaticMarkup(createElement(Ctx.Provider, { value: new Proxy({}, { get: () => () => {} }) as never }, createElement(TerminalCard, { call: call as never })));

describe("tool output previews in history", () => {
  it("the step's result carries the ref to its whole output", () => {
    const turn = fromHistory(rows({ content: '{"output":"one line\\n","exit_code":0}', vixi_output: { bytes: 90_000, truncated: true } }) as never)[1]!;
    expect(turn.tools[0]!.result?.partial).toEqual({ sessionId: "s1", messageId: "3", bytes: 90_000 });
    expect(turn.tools[0]!.status).toBe("done");
  });
  it("a previewed terminal output offers Show output even when the preview is short; a whole one shows its line count", () => {
    const cut = fromHistory(rows({ content: '{"output":"one line\\n","exit_code":0}', vixi_output: { bytes: 90_000, truncated: true } }) as never)[1]!.tools[0]!;
    const html = card(cut);
    expect(html).toContain("app.chat.devices.tools.showOutput");
    expect(html).not.toContain("outputLines");
    const whole = fromHistory(rows({ content: '{"output":"one line\\n","exit_code":0}' }) as never)[1]!.tools[0]!;
    expect(card(whole)).not.toContain("showOutput");
  });
});
