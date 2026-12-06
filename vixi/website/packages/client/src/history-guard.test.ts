// QA-016 / QA-017: a chat's history is never a helper's transcript; protocol markers never reach titles or search.
import { describe, expect, it } from "vitest";
import {
  deviceKeyFromSeed, HermesApiError, HermesClient, HISTORY_REDIRECTED, injectedUserRows, isFalseFailure, memoryStore, stopReasonOf, stripProtocolMarkers,
} from "./index";

const OPEN = "[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered once at this position; not tool output and not a new delivery when replayed from conversation history]";
const OOB = (t: string) => `${OPEN}\n${t}\n[/OUT-OF-BAND USER MESSAGE]`;

function client(routes: (url: string) => unknown) {
  return new HermesClient({
    apiUrl: "https://api", edgeUrl: "https://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)),
    device: { name: "t", platform: "web" },
    fetch: (async (url: string) => {
      const body = routes(url);
      return body === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(body));
    }) as unknown as typeof fetch,
  });
}

describe("messages() never returns a helper's transcript as the chat (QA-016)", () => {
  it("refuses a history the instance resolved to a subagent session", async () => {
    const c = client((url) => {
      if (url.includes("/u/api/sessions/root/messages")) return { object: "list", session_id: "20261109_095446_dace1d", data: [{ id: 1, role: "user", content: "search the trade data" }] };
      if (url.endsWith("/u/api/sessions/20261109_095446_dace1d")) return { session: { id: "20261109_095446_dace1d", source: "subagent" } };
      return undefined;
    });
    const err = await c.messages("root").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HermesApiError);
    expect((err as HermesApiError).code).toBe(HISTORY_REDIRECTED);
  });
  it("recognises a swarm member's transcript even when the session lookup fails", async () => {
    const c = client((url) => (url.includes("/messages")
      ? { session_id: "child", data: [{ id: 1, role: "user", content: "RUN CONTEXT (run run_0aa8; you are member sa-2)\n…" }] } : undefined));
    await expect(c.messages("root")).rejects.toMatchObject({ code: HISTORY_REDIRECTED });
  });
  it("follows a compression continuation (another id that is the same chat)", async () => {
    const c = client((url) => {
      if (url.includes("/messages")) return { session_id: "tip", data: [{ id: 9, role: "assistant", content: "answer" }] };
      if (url.endsWith("/u/api/sessions/tip")) return { session: { id: "tip", source: "api_server" } };
      return undefined;
    });
    expect((await c.messages("root")).map((m) => m.content)).toEqual(["answer"]);
  });
});

describe("protocol markers (QA-017)", () => {
  it("strips the marker anywhere, including a title cut mid-marker", () => {
    expect(stripProtocolMarkers(OOB("Go on"))).toBe("Go on");
    expect(stripProtocolMarkers("[OUT-OF-BAND USER MESSAGE — a direct message from the us")).toBe("");
    expect(stripProtocolMarkers("Canadian economy")).toBe("Canadian economy");
  });
  it("cleans chat titles, previews and search hits", async () => {
    const c = client((url) => {
      if (url.includes("/u/api/sessions?")) return { data: [{ id: "s1", title: OOB("Lead update"), preview: OOB("hello") }, { id: "s2", title: "Plain" }] };
      if (url.includes("/u/api/sessions/search")) return { results: [{ session_id: "s1", title: OOB("T"), snippet: `${OPEN}\nbudget`, role: "user" }] };
      if (url.includes("/v1/sessions?")) return { sessions: [] };
      return undefined;
    });
    expect((await c.sessions()).map((s) => [s.title, s.preview])).toEqual([["Lead update", "hello"], ["Plain", undefined]]);
    expect((await c.searchSessions("budget"))[0]).toMatchObject({ title: "T", snippet: "budget" });
  });
  it("classifies injected rows by transcript", () => {
    const rows = [
      { role: "user", content: OOB("Go on"), display_kind: "steer" },
      { role: "assistant", content: "ok" },
      { role: "user", content: "Go on" },
      { role: "user", content: OOB("Keep it short"), display_kind: "steer" },
      { role: "user", content: OOB("The run's budget is used up.") },
      { role: "user", content: "plain" },
    ];
    expect([...injectedUserRows(rows, "chat")]).toEqual([
      [0, { show: "hidden" }], [3, { show: "user", text: "Keep it short" }], [4, { show: "team", text: "The run's budget is used up." }]]);
    expect(injectedUserRows(rows, "helper").get(0)).toEqual({ show: "team", text: "Go on" });
  });
});

describe("turn outcomes (QA-016 / QA-018)", () => {
  it("a failure whose error is the stored final answer is not a failure", () => {
    expect(isFalseFailure({ state: "failed", error: "All three files are ready.\n" }, "Sharing.\n\nAll three files are ready.")).toBe(true);
    expect(isFalseFailure({ state: "failed", error: "Provider unavailable" }, "All three files are ready.")).toBe(false);
    expect(isFalseFailure({ state: "cancelled", error: null }, "x")).toBe(false);
  });
  it("says why a turn stopped", () => {
    expect(stopReasonOf({ state: "cancelled" })).toEqual({ kind: "user" });
    expect(stopReasonOf({ state: "interrupted" })).toEqual({ kind: "restart" });
    expect(stopReasonOf(null, ['{"success": false, "error": "Interrupted"}', '{"error": "Stopped: the budget is used up and this helper was asked to wrap up. Return now."}']))
      .toEqual({ kind: "text", text: "the budget is used up and this helper was asked to wrap up" });
    expect(stopReasonOf(null, ['{"success": false, "error": "Interrupted"}'])).toEqual({ kind: "interrupted" });
    expect(stopReasonOf(null, ["ok"])).toBeNull();
  });
});

describe("isFalseFailure short errors", () => {
  it("does not treat a short real error that merely ends the partial text as a completed turn", async () => {
    const { isFalseFailure } = await import("./activity");
    expect(isFalseFailure({ state: "failed", error: "timeout" }, "I was waiting for the server and hit a timeout")).toBe(false);
    expect(isFalseFailure({ state: "failed", error: "Done." }, "Done.")).toBe(true);
  });
});

describe("review follow-ups (QA-016)", () => {
  it("endedWithAnswer reads the last assistant row's finish_reason", async () => {
    const { endedWithAnswer } = await import("./activity");
    expect(endedWithAnswer([{ role: "assistant", finish_reason: "tool_calls" }, { role: "tool" }, { role: "assistant", finish_reason: "stop" }])).toBe(true);
    expect(endedWithAnswer([{ role: "assistant", finish_reason: "stop" }, { role: "assistant", finish_reason: null }])).toBe(false);
    expect(endedWithAnswer([{ role: "tool" }])).toBe(false);
  });
  it("looks a resolved session's source up once", async () => {
    let lookups = 0;
    const c = client((url) => {
      if (url.includes("/messages")) return { session_id: "tip", data: [{ id: 9, role: "assistant", content: "answer" }] };
      if (url.endsWith("/u/api/sessions/tip")) { lookups++; return { session: { id: "tip", source: "api_server" } }; }
      return undefined;
    });
    await c.messages("root"); await c.messages("root");
    expect(lookups).toBe(1);
  });
});
