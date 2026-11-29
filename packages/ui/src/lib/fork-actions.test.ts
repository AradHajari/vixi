import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AssistantTurn, UserMessage } from "../components/app/chat/message";
import { Ctx } from "../components/app/workspace/context";
import { fromHistory } from "./chat";

vi.mock("../components/app/file-data", async (orig) => ({ ...(await orig<object>()), useFileMeta: () => null, useFileMetaState: () => ({ info: null, missing: false }) }));

const [user, answer] = fromHistory([{ role: "user", content: "plan paris" }, { role: "assistant", content: "Day one: the Louvre." }] as never);
const wrap = (el: React.ReactElement) => renderToStaticMarkup(createElement(Ctx.Provider, { value: new Proxy({}, { get: () => () => {} }) as never }, el));
const turn = (extra: object = {}, m = answer!) => wrap(createElement(AssistantTurn, { m, onAnswer: () => {}, onRetry: () => {}, canRetry: false, ...extra }));

describe("Fork chat from here", () => {
  it("is under a finished answer, with its tooltip", () => {
    const html = turn({ onFork: () => {} });
    expect(html).toContain('data-testid="fork-chat"');
    expect(html).toContain('title="app.chat.edit.forkTitle"');
  });
  it("is not offered when the chat is running or the answer was summarized away (no callback)", () => {
    expect(turn()).not.toContain('data-testid="fork-chat"');
  });
  it("is not shown while this answer is still streaming, or when it failed", () => {
    expect(turn({ onFork: () => {} }, { ...answer!, status: "streaming" })).not.toContain('data-testid="fork-chat"');
    expect(turn({ onFork: () => {} }, { ...answer!, status: "error", error: "x" })).not.toContain('data-testid="fork-chat"');
  });
  it("is gone from your own message, where Edit stays", () => {
    const html = wrap(createElement(UserMessage, { m: user!, onEdit: () => {}, ...({ onBranch: () => {} } as object) }));
    expect(html).toContain('data-testid="edit-message"');
    expect(html).not.toContain('data-testid="branch-message"');
    expect(html).not.toContain('data-testid="fork-chat"');
  });
});
