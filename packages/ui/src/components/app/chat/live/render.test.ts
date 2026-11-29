import { beforeAll, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { uiActionText } from "@hermes/protocol";
import { AssistantTurn, UserMessage } from "../message";
import { Ctx } from "../../workspace/context";
import type { UiMessage } from "../../../../lib/chat";
import { LiveCardsStatic } from "./context";
import { allFixtures, mergeCard, showCall } from "./fixtures";
import { loadParts } from "../../../lazy-part";

beforeAll(() => loadParts()); // the live card (and other parts) load on use in the app

vi.spyOn(console, "error").mockImplementation(() => {}); // missing i18n keys (no dictionary in tests)
const ws = new Proxy({}, { get: () => () => {} }) as never;

function render(tools: UiMessage["tools"], extra: UiMessage[] = []) {
  const turn: UiMessage = { id: "a1", role: "assistant", content: "Here is the merge.", tools: tools.map((t) => ({ ...t, textOffset: 18 })), status: "done" };
  const all = [turn, ...extra];
  return renderToStaticMarkup(createElement(Ctx.Provider, { value: ws }, createElement(LiveCardsStatic, { calls: all.flatMap((m) => m.tools), children:
    all.map((m) => m.role === "user" ? createElement(UserMessage, { key: m.id, m }) : createElement(AssistantTurn, { key: m.id, m, onAnswer: () => {}, onRetry: () => {}, canRetry: false })) })));
}

describe("live cards in the thread", () => {
  it("renders every fixture as a card in place of its tool row", () => {
    for (const f of allFixtures()) {
      const html = render([showCall("t1", "c_1", f.spec)]);
      expect(html, f.name).toContain('data-testid="live-card"');
      expect(html, f.name).not.toContain('data-fallback');
      expect(html, f.name).not.toContain('data-testid="tool-pill"');
    }
  });

  it("shows the latest version from a later ui_update and hides the update", () => {
    const update = { id: "t2", name: "ui_update", args: { card_id: "c_1" }, preview: null, status: "done" as const, startedAt: null, endedAt: null, textOffset: 0,
      result: { json: { ok: true, card_id: "c_1", version: 3, spec: mergeCard("merged") } } };
    const html = render([showCall("t1", "c_1", mergeCard("conflict"))], [{ id: "a2", role: "assistant", content: "Merged.", tools: [update], status: "done" }]);
    expect(html.match(/data-testid="live-card"/g)?.length).toBe(1);
    expect(html).toContain('data-version="3"');
    expect(html).toContain("Merged");
  });

  it("falls back to the summary for an unknown component", () => {
    const spec = { ...mergeCard("conflict"), body: [{ type: "hologram", id: "x" }] } as never;
    const html = render([showCall("t1", "c_1", spec)]);
    expect(html).toContain("data-fallback");
    expect(html).toContain("2 files conflict");
  });

  it("shows a sent click as a chip, not the raw line", () => {
    const line = uiActionText({ card_id: "c_1", version: 1, action_id: "resolve", label: "Resolve", values: {} });
    const html = render([showCall("t1", "c_1", mergeCard("conflict"))], [{ id: "u1", role: "user", content: line, tools: [], status: "done" }]);
    expect(html).toContain('data-testid="live-action-chip"');
    expect(html).not.toContain("[card c_1");
  });
});
