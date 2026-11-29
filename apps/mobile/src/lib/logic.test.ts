import type { ChatEvent, Connection } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { attentionCount, browserOffline, cardView, mergeConnections } from "./connections";
import { agoPhrase, agoSpoken, money, relTime } from "./format";
import { chipLabel, modeName } from "./approvals";
import { dateGroups, plainPreview } from "./format";
import { latexRuns, latexToUnicode } from "./math";
import { calloutOf, INLINE_TOKEN_RE, prepareMarkdown } from "./mdprep";
import { alignRunStart, applyEvent, approvalOutcome, assistantTurn, browserCalls, carryApprovals, contentText, deviceMarks, finish, keepOutcome, lostTurn, markInterrupted, messagesToTurns, runError, orbFor, setApproval, statusLine, tappedOutcome, turnParts, userTurn, workedMs } from "./turns";
import { revealStep } from "@hermes/client/reveal";
import { isBrowserTool } from "@hermes/client";

const ev = (type: string, extra: Record<string, unknown> = {}) => ({ type, raw: {}, ...extra }) as ChatEvent;

describe("approvals", () => {
  const req = (requestId = "q1") => ({
    type: "approval.request", raw: {},
    approval: { runId: "r1", requestId, command: "rm -rf build", description: "recursive delete", choices: ["once", "always", "deny"] },
  }) as ChatEvent;
  it("adds a card once per request, answers it, expires unanswered cards when the turn ends", () => {
    let t = applyEvent(applyEvent(assistantTurn(), req()), req());
    expect(t.approvals).toMatchObject([{ runId: "r1", requestId: "q1", command: "rm -rf build", state: "pending" }]);
    t = applyEvent(t, req("q2"));
    t = setApproval(t, { runId: "r1", requestId: "q1" }, approvalOutcome("always", true));
    t = finish(t, "done");
    expect(t.approvals!.map((a) => a.state)).toEqual(["always", "expired"]);
    expect(approvalOutcome("deny", true)).toBe("denied");
    expect(approvalOutcome("once", true)).toBe("approved");
    expect(approvalOutcome("once", false)).toBe("expired");
    // QA-012: a tap on a card answered first shows that answer
    expect(tappedOutcome("once", { ok: false, answered: { choice: "once", via: "timer", afterS: 20 } })).toEqual({ state: "timer", timerAfter: 20 });
    expect(tappedOutcome("once", { ok: false, answered: { choice: "once", via: "auto" } })).toEqual({ state: "auto" });
    expect(tappedOutcome("once", { ok: false, answered: { choice: "deny" } })).toEqual({ state: "denied" });
    expect(tappedOutcome("session", { ok: true })).toEqual({ state: "approved", scope: "session" });
    expect(tappedOutcome("once", { ok: false })).toEqual({ state: "expired" });
  });
  it("per-chat chip label (Smart can be a chat's own mode)", () => {
    expect(chipLabel({ effective: "smart", sessionMode: "smart" })).toBe("Smart · this chat");
    expect(chipLabel({ effective: "auto", sessionMode: "auto" })).toBe("Auto · this chat");
    expect(chipLabel({ effective: "manual", sessionMode: "manual" })).toBe("Ask · this chat");
    expect(chipLabel({ effective: "manual", sessionMode: null })).toBe("Ask");
    expect(["manual", "smart", "auto"].map((m) => modeName(m as "manual"))).toEqual(["Ask", "Smart", "Auto"]); // = web pill words
  });
  it("a card the chat's switch to Auto settled reads Allowed by Auto; a device's answer doesn't", () => {
    const resp = (raw: Record<string, unknown>) => ({ type: "approval.responded", raw }) as unknown as ChatEvent;
    let t = applyEvent(applyEvent(assistantTurn(), req("q1")), req("q2"));
    t = applyEvent(t, resp({ run_id: "r1", request_id: "q1", choice: "once", via: "auto" }));
    t = applyEvent(t, resp({ run_id: "r1", request_id: "q2", choice: "once" }));
    expect(t.approvals!.map((a) => a.state)).toEqual(["auto", "approved"]);
  });
  it("iOS QA r2: reloading the stored transcript keeps the answered cards (who decided) on their turn", () => {
    const resp = (raw: Record<string, unknown>) => ({ type: "approval.responded", raw }) as unknown as ChatEvent;
    const live = finish(applyEvent(applyEvent(assistantTurn(), req("q1")), resp({ run_id: "r1", request_id: "q1", choice: "once", via: "timer", after_s: 20 })), "done");
    const cur = [userTurn("hi"), live];
    const stored = [userTurn("hi"), { ...assistantTurn(), status: "done" as const, text: "ok" }];
    const out = carryApprovals(cur, stored);
    expect(out[1]!.approvals!.map((a) => [a.state, a.timerAfter])).toEqual([["timer", 20]]);
    expect(out[1]!.text).toBe("ok");
    // a different shape (a turn more or less) is left alone
    expect(carryApprovals(cur, [...stored, { ...assistantTurn(), status: "done" as const }])).toHaveLength(3);
    expect(carryApprovals([userTurn("hi")], stored)).toBe(stored);
  });
  it("iOS QA r2: a card the answer timer allowed reads as the timer's answer, not the person's tap", () => {
    const resp = (raw: Record<string, unknown>) => ({ type: "approval.responded", raw }) as unknown as ChatEvent;
    let t = applyEvent(applyEvent(assistantTurn(), req("q1")), req("q2"));
    t = applyEvent(t, resp({ run_id: "r1", request_id: "q1", choice: "once", via: "timer", after_s: 20 }));
    t = applyEvent(t, resp({ run_id: "r1", request_id: "q2", choice: "deny", via: "timer" }));
    expect(t.approvals!.map((a) => [a.state, a.timerAfter])).toEqual([["timer", 20], ["denied", undefined]]);
  });
  it("QA-012: a helper's card expires when the helper stops waiting, and leaves the turn while it still waits", () => {
    const helper = (requestId: string) => ({
      type: "approval.request", raw: {},
      approval: { runId: "r1", requestId, command: "curl", description: "upload", choices: ["once", "deny"],
        helper: { runId: "sw1", memberId: "sa_1", goal: "A", node: null, childSessionId: null } },
    }) as ChatEvent;
    let t = applyEvent(applyEvent(applyEvent(assistantTurn(), helper("h1")), helper("h2")), req("own"));
    t = applyEvent(t, { type: "approval.expired", raw: { run_id: "r1", request_id: "h1", reason: "timeout" } } as unknown as ChatEvent);
    expect(t.approvals!.map((a) => a.state)).toEqual(["expired", "pending", "pending"]);
    t = finish(t, "done");
    // h2 still waits on its helper: the Run card shows it now; the turn's own card can no longer be answered
    expect(t.approvals!.map((a) => [a.requestId, a.state])).toEqual([["h1", "expired"], ["own", "expired"]]);
  });
});

describe("turn reducer", () => {
  it("accumulates deltas and tool steps, then completes", () => {
    let t = assistantTurn();
    t = applyEvent(t, ev("tool.started", { name: "web_search" }));
    expect(orbFor(t)).toBe("thinking");
    t = applyEvent(t, ev("tool.completed", { name: "web_search" }));
    t = applyEvent(t, ev("assistant.delta", { delta: "Hel" }));
    expect(orbFor(t)).toBe("speaking");
    t = applyEvent(t, ev("assistant.delta", { delta: "lo" }));
    t = applyEvent(t, ev("run.completed"));
    expect(t).toMatchObject({ text: "Hello", status: "done", steps: [{ name: "web_search", status: "done" }] });
    expect(orbFor(t)).toBe("done");
  });
  it("closes the matching running step even when steps interleave", () => {
    let t = assistantTurn();
    t = applyEvent(t, ev("tool.started", { name: "a" }));
    t = applyEvent(t, ev("tool.started", { name: "b" }));
    t = applyEvent(t, ev("tool.failed", { name: "a" }));
    expect(t.steps.map((s) => s.status)).toEqual(["failed", "running"]);
  });
  it("stop marks running steps failed and keeps partial text", () => {
    let t = applyEvent(applyEvent(assistantTurn(), ev("tool.started", { name: "x" })), ev("assistant.delta", { delta: "partial" }));
    t = finish(t, "stopped");
    expect(t).toMatchObject({ status: "stopped", text: "partial", steps: [{ status: "failed" }] });
    expect(finish(t, "done").status).toBe("stopped"); // terminal states are sticky
  });
  it("run.failed carries the error", () => {
    const t = applyEvent(assistantTurn(), { type: "run.failed", raw: { error: "model overloaded" } });
    expect(t).toMatchObject({ status: "error", error: "model overloaded" });
  });
  it("maps stored messages to turns, folding tool calls into steps", () => {
    const turns = messagesToTurns([
      { role: "user", content: "find flights" },
      { role: "assistant", content: "", tool_calls: [{ function: { name: "flights.search" } }] },
      { role: "tool", content: "{...}" },
      { role: "assistant", content: [{ type: "text", text: "Found 3." }] },
    ]);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toMatchObject({ role: "assistant", text: "Found 3.", steps: [{ name: "flights.search" }] });
  });
  it("extracts text from content shapes", () => {
    expect(contentText("a")).toBe("a");
    expect(contentText([{ text: "a" }, { content: "b" }])).toBe("a\nb");
    expect(contentText(null)).toBe("");
  });
});

describe("connections hub", () => {
  const server: Connection[] = [
    { id: "google", name: "Google", kind: "oauth", icon: "google", state: "not_connected", unlocks: [], configured: false },
    { id: "codex", name: "Codex", kind: "device_code", icon: "openai", state: "connected", account: "alex@x", unlocks: ["Coding"], configured: true },
    { id: "spotify", name: "Spotify", kind: "oauth", icon: "spotify", state: "needs_attention", unlocks: ["Music"], configured: true },
    { id: "extra", name: "Extra", kind: "secret", icon: "key", state: "not_connected", unlocks: ["x"], configured: true },
  ];
  const cards = mergeConnections(server);
  it("keeps the shared order and appends unknown server cards", () => {
    expect(cards[0].id).toBe("google");
    expect(cards[cards.length - 1].id).toBe("extra");
    expect(cards.find((c) => c.id === "google")!.unlocks).toContain("Gmail"); // filled from connections.json
  });
  it("disables not-configured providers", () => {
    expect(cardView(cards.find((c) => c.id === "google")!)).toMatchObject({ disabled: true, label: "Coming soon", action: "request" });
  });
  it("shows connected account and reconnect", () => {
    expect(cardView(cards.find((c) => c.id === "codex")!)).toMatchObject({ label: "Connected as alex@x", action: "disconnect" });
    expect(cardView(cards.find((c) => c.id === "spotify")!)).toMatchObject({ tone: "warn", action: "reconnect" });
    expect(attentionCount(cards)).toBe(1);
  });
  it("S9: a paired browser whose extension is not linked reads Offline with Set up again, not Connected", () => {
    const ext = (browsers: Connection["browsers"], state: Connection["state"] = "connected"): Connection => ({
      id: "chrome", name: "Chrome", kind: "extension", icon: "chrome", state, unlocks: ["Your tabs"], configured: true, ...(browsers ? { browsers } : {}) });
    const card = (c: Connection) => mergeConnections([c]).find((x) => x.id === "chrome")!;
    const off = card(ext([{ id: "n1", name: "Chrome on Mac", online: false, lastSeenAt: "2026-11-10T10:00:00Z" }]));
    expect(browserOffline(off)).toBe(true);
    expect(cardView(off)).toMatchObject({ label: "Offline", tone: "warn", action: "reconnect" });
    expect(attentionCount([off])).toBe(1);
    // one browser linked is enough; no list (older control) or nothing paired is unknown, never offline
    expect(cardView(card(ext([{ id: "n1", name: "a", online: false, lastSeenAt: null }, { id: "n2", name: "b", online: true, lastSeenAt: null }])))).toMatchObject({ label: "Connected", action: "disconnect" });
    expect(browserOffline(card(ext(undefined)))).toBe(false);
    expect(browserOffline(card(ext([{ id: "n1", name: "a", online: false, lastSeenAt: null }], "not_connected")))).toBe(false);
  });
  it("never asks an OAuth app to reconnect for permissions; some access off is neutral (UX-CONN-6)", () => {
    const [slack] = mergeConnections([{ id: "slack", name: "Slack", kind: "oauth", icon: "slack", state: "connected", account: "HQ", unlocks: ["x"], configured: true, needsReconnect: true, missingScopes: ["search:read"],
      access: [{ id: "slack_read", on: false, write: false }, { id: "slack_send", on: false, write: true }], limited: true }])
      .filter((c) => c.id === "slack");
    expect(slack!.needsReconnect).toBeUndefined();
    expect(slack!.access).toHaveLength(2);
    expect(cardView(slack!)).toMatchObject({ label: "HQ · some access off", tone: "dim", action: "disconnect" });
  });
  it("keeps the permission reconnect for a Shopify store install", () => {
    const [shop] = mergeConnections([{ id: "shopify", name: "Shopify", kind: "shop_install", icon: "shopify", state: "connected", account: "x.myshopify.com", unlocks: ["x"], configured: true, needsReconnect: true }])
      .filter((c) => c.id === "shopify");
    expect(cardView(shop!)).toMatchObject({ label: "Needs new permissions", tone: "warn", action: "grant" });
  });
  it("a connecting tile is never a dead end", () => {
    const [g] = mergeConnections([{ id: "google", name: "Google", kind: "oauth", icon: "google", state: "connecting", unlocks: ["x"], configured: true }]).filter((c) => c.id === "google");
    expect(cardView(g!)).toMatchObject({ action: "connect", disabled: false });
  });
  it("treats unknown server state as unavailable", () => {
    expect(mergeConnections(null).every((c) => !c.configured)).toBe(true);
  });
});

describe("format", () => {
  it("relative times", () => {
    const now = Date.parse("2026-10-15T12:00:00Z");
    expect(relTime(now / 1000 - 30, now)).toBe("now");
    expect(relTime("2026-10-15T11:00:00Z", now)).toBe("1h");
    expect(relTime(undefined, now)).toBe("");
    expect(agoPhrase(now / 1000 - 30, now, "seen")).toBe("seen just now");
    expect(agoPhrase(now / 1000 + 500, now, "seen")).toBe("seen just now");
    expect(agoPhrase(now - 5 * 60_000, now, "seen")).toBe("seen 5 min ago");
    expect(agoPhrase(now - 3 * 3600_000, now)).toBe("3 h ago");
    expect(agoPhrase(undefined, now, "seen")).toBe("");
    expect(agoSpoken(now - 60_000, now)).toBe("1 minute ago");
    expect(agoPhrase(now - 30 * 86400_000, now, "seen")).not.toMatch(/ago/);
  });
  it("money", () => {
    expect(money(23.4, "CAD")).toMatch(/23\.40/);
  });
});

describe("turn model (same as web lib/chat.ts)", () => {
  const started = (name: string, raw: Record<string, unknown> = {}) => ({ type: "tool.started", name, raw }) as ChatEvent;
  it("keeps args, preview, timings and where in the text each call happened", () => {
    let t = assistantTurn(1000);
    t = applyEvent(t, ev("assistant.delta", { delta: "I’ll check.\n\n" }), 1000);
    t = applyEvent(t, started("browser_navigate", { args: { url: "https://www.google.com/travel/flights" }, preview: "google.com" }), 1100);
    expect(statusLine(t)).toBe("Opening google.com");
    t = applyEvent(t, { type: "tool.completed", name: "browser_navigate", raw: { result: JSON.stringify({ success: true, screenshot: "https://x.test/s.png" }) } } as ChatEvent, 2100);
    t = applyEvent(t, ev("assistant.delta", { delta: "Found it." }), 2200);
    expect(t.steps[0]).toMatchObject({ args: { url: "https://www.google.com/travel/flights" }, preview: "google.com", status: "done", startedAt: 1100, endedAt: 2100, textOffset: 13 });
    expect(t.steps[0]!.result?.images).toEqual(["https://x.test/s.png"]);
    const parts = turnParts(t);
    expect(parts.map((p) => p.kind)).toEqual(["text", "tools", "text"]);
    expect(statusLine(t)).toBe("Writing…");
    expect(statusLine({ ...t, text: "" })).toBe("Thinking…");
    t = applyEvent(t, ev("run.completed"), 3000);
    expect(t).toMatchObject({ status: "done", startedAt: 1000, endedAt: 3000 });
    expect(workedMs(t)).toBe(2000);
    expect(statusLine(t)).toBeNull();
  });
  it("attaches results from run.completed's transcript and skips internal tools", () => {
    let t = applyEvent(assistantTurn(), started("_thinking"));
    t = applyEvent(t, started("node_run", { args: { command: "df -h" } }));
    expect(t.steps).toHaveLength(1);
    t = applyEvent(t, { type: "run.completed", raw: { messages: [
      { role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "node_run", arguments: JSON.stringify({ command: "df -h" }) } }] },
      { role: "tool", tool_call_id: "c1", content: JSON.stringify({ ok: true, result: { exit_code: 0, stdout: "disk ok" } }) },
    ] } } as ChatEvent);
    expect(t.steps[0]).toMatchObject({ status: "done", callId: "c1" });
    expect((t.steps[0]!.result?.json as { result: { stdout: string } }).result.stdout).toBe("disk ok");
  });
  it("says when it waits for an approval", () => {
    const t = applyEvent(assistantTurn(), { type: "approval.request", raw: {}, approval: { runId: "r", requestId: "q", command: "rm -rf build", description: "", choices: ["once", "deny"] } } as ChatEvent);
    expect(statusLine(t)).toBe("Waiting for you");
  });
  it("folds history: calls with results, text offsets, user attachments", () => {
    const id = "f_" + "a".repeat(20);
    const turns = messagesToTurns([
      { role: "user", content: `look at this\n\n<attachments>\n- photo.png | image | /opt/data/files/${id}/photo.png | hermes-file:${id}\n</attachments>` },
      { role: "assistant", content: "Checking.", tool_calls: [{ id: "c1", function: { name: "web_search", arguments: "{\"query\":\"e-bikes\"}" } }] },
      { role: "tool", tool_call_id: "c1", content: JSON.stringify({ results: [{ title: "A", url: "https://a.test" }] }) },
      { role: "assistant", content: "Done." },
    ]);
    expect(turns[0]).toMatchObject({ role: "user", text: "look at this", attachments: [{ id, name: "photo.png" }] });
    // "Checking." was said before the search, so the search sits after it.
    expect(turns[1]!.steps[0]).toMatchObject({ name: "web_search", args: { query: "e-bikes" }, textOffset: "Checking.".length });
    expect(turns[1]!.steps[0]!.result?.json).toBeTruthy();
    expect(turnParts(turns[1]!).map((p) => p.kind)).toEqual(["text", "tools", "text"]);
  });
  it("user turns carry attachments; browser calls across turns are collected in order", () => {
    expect(userTurn("hi", [{ id: "f1", name: "a.pdf" }]).attachments).toEqual([{ id: "f1", name: "a.pdf" }]);
    let a = applyEvent(assistantTurn(), started("browser_navigate", { args: { url: "https://a.test" } }));
    a = applyEvent(a, started("web_search"));
    let b = applyEvent(assistantTurn(), started("user_browser_click", { args: { x: 1, y: 2 } }));
    b = finish(b, "done");
    expect(browserCalls([a, userTurn("x"), b], isBrowserTool).map((c) => c.name)).toEqual(["browser_navigate", "user_browser_click"]);
  });
});

describe("markdown pre-pass", () => {
  it("pulls inline and display math out, leaves code alone", () => {
    const p = prepareMarkdown("Let $x = r\\cos\\theta$ and \\(y\\).\n\n$$\n\\int_0^1 x\\,dx\n$$\n\n`$not math$`\n\n```\n$also not$\n```\n\nIt costs $5 and $10.");
    expect(p.math).toEqual(["x = r\\cos\\theta", "y"]);
    expect(p.md).toContain("```math\n\\int_0^1 x\\,dx\n```");
    expect(p.md).toContain("`$not math$`");
    expect(p.md).toContain("$also not$");
    expect(p.md).toContain("$5 and $10");
    expect([...p.md.matchAll(INLINE_TOKEN_RE)]).toHaveLength(2);
  });
  it("footnotes are numbered by first reference and their definitions removed", () => {
    const p = prepareMarkdown("A claim.[^src] Another.[^1]\n\n[^1]: First.\n[^src]: Poisson.");
    expect(p.footnotes).toEqual([{ id: "src", text: "Poisson." }, { id: "1", text: "First." }]);
    expect(p.md).not.toContain("Poisson");
  });
  it("callouts", () => {
    expect(calloutOf("[!NOTE]\nThe same trick")).toEqual({ kind: "NOTE", title: "Note", rest: "The same trick" });
    expect(calloutOf("[!warning] Careful\nx")).toMatchObject({ kind: "WARNING", title: "Careful" });
    expect(calloutOf("plain quote")).toBeNull();
  });
});

describe("LaTeX to Unicode", () => {
  it("reads like math", () => {
    expect(latexToUnicode("\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}")).toBe("∫_(−∞)^∞ e^(−x²) dx = √π");
    expect(latexToUnicode("\\frac{1}{\\sqrt{2\\pi}}")).toBe("1⁄√(2π)");
    expect(latexToUnicode("\\tfrac{1}{2}")).toBe("½");
    expect(latexToUnicode("\\mathbb{R}^n")).toBe("ℝⁿ");
    expect(latexToUnicode("\\lVert x \\rVert^2")).toBe("‖ x ‖²");
    expect(latexToUnicode("r\\cos\\theta")).toBe("r cos θ");
    expect(latexRuns("e^{-x^2}")).toEqual([{ text: "e" }, { text: "−x²", script: "sup" }]);
    expect(latexToUnicode("a \\leq b \\approx c")).toBe("a ≤ b ≈ c");
    expect(latexToUnicode("\\text{if } x_1")).toBe("if x₁");
  });
});

describe("helpers", () => {
  it("groups chats by recency", () => {
    const now = new Date(2026, 9, 16, 15).getTime();
    const g = dateGroups([{ t: now - 3600_000 }, { t: now - 26 * 3600_000 }, { t: now - 4 * 86400_000 }, { t: now - 40 * 86400_000 }], (x) => x.t, now);
    expect(g.map((x) => x.title)).toEqual(["Today", "Yesterday", "Previous 7 days", "Older"]);
  });
  it("chat previews drop markdown, keep prices", () => {
    expect(plainPreview("## 1. **Bold** costs $24.99 [report.pdf](hermes-fil")).toBe("1. Bold costs $24.99 report.pdf");
  });
  it("reveals streamed text at an adaptive, time-based rate", () => {
    expect(revealStep(0, 5, 0, false)).toBe(0);
    expect(revealStep(0, 1000, 100, false)).toBeCloseTo(0 + 0.1 * (40 + 1500 + 8 * 200), 5);
    expect(revealStep(0, 1000, 100, true)).toBeCloseTo(400, 5);
  });
});

describe("live transcript merge", () => {
  it("attaches results saved mid-run and is a no-op without new ones", async () => {
    const { applyEvent, assistantTurn, mergeTranscript } = await import("./turns");
    const t = applyEvent(assistantTurn(), { type: "tool.started", name: "browser_navigate", raw: { args: { url: "https://x.dev" } } });
    const hist = [{ role: "user", content: "go" }];
    expect(mergeTranscript(t, hist)).toBe(t);
    const live = [...hist,
      { role: "assistant", content: "", tool_calls: [{ id: "a", function: { name: "browser_navigate", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "a", content: "{\"screenshot\":\"data:image/png;base64,AAAA\"}" }];
    const next = mergeTranscript(t, live);
    expect(next.steps[0]!.result?.images).toEqual(["data:image/png;base64,AAAA"]);
    expect(mergeTranscript(next, live)).toBe(next);
  });
});

describe("scheduled-job instructions never show as the person's words", () => {
  const cron = "[IMPORTANT: You are running as a scheduled cron job. DELIVERY: ...]\n\nRemind the user to stretch.";
  it("messagesToTurns drops them and keeps the answer", async () => {
    const { messagesToTurns } = await import("./turns");
    const turns = messagesToTurns([{ id: 1, role: "user", content: cron }, { id: 2, role: "assistant", content: "Time to stretch!" }] as never);
    expect(turns.map((t) => [t.role, t.text])).toEqual([["assistant", "Time to stretch!"]]);
  });
  it("the chat-list preview doesn't print them", async () => {
    const { plainPreview } = await import("./format");
    expect(plainPreview(cron)).toBe("Scheduled reminder");
    expect(plainPreview("Hello **there**")).toBe("Hello there");
    expect(plainPreview("[connection google] connected Google as a@b.com")).toBe("Connected Google");
  });
  it("the Connected preview follows the device language", async () => {
    const { plainPreview } = await import("./format");
    const { setLiveLocale } = await import("@/components/chat/live/strings");
    setLiveLocale("fr");
    try { expect(plainPreview("[connection google] connected Google as a@b.com")).toBe("Google connecté"); } finally { setLiveLocale(null); }
  });
});

describe("live thinking", () => {
  const ev = (type: string, raw: unknown = {}) => ({ type, raw }) as never;
  const think = (delta: string) => ev("tool.progress", { tool_name: "_reasoning", delta });
  it("streams into one text, live until the model says or does something else", () => {
    let t = assistantTurn();
    t = applyEvent(t, think("Need to "));
    t = applyEvent(t, think("open it."));
    expect([t.thinking, t.thinkingLive]).toEqual(["Need to open it.", true]);
    t = applyEvent(t, { type: "tool.started", name: "terminal", raw: {} } as never);
    expect(t.thinkingLive).toBe(false);
    t = applyEvent(t, think("Now check."));
    expect(t.thinking).toBe("Need to open it.\n\nNow check.");
  });
  it("folds stored reasoning of history into one text", () => {
    const [, turn] = messagesToTurns([{ role: "user", content: "x" }, { role: "assistant", content: "a", reasoning: "One." }, { role: "assistant", content: "b", reasoning_content: "Two." }] as never);
    expect(turn!.thinking).toBe("One.\n\nTwo.");
  });
});

describe("tool call pairing by call id", () => {
  it("parallel same-name calls complete the right step", () => {
    const ev = (type: string, id: string, extra: object = {}) => ({ type, name: "terminal", raw: { tool_call_id: id, ...extra } }) as never;
    let t = assistantTurn(0);
    t = applyEvent(t, ev("tool.started", "a", { preview: "one" }), 1);
    t = applyEvent(t, ev("tool.started", "b", { preview: "two" }), 2);
    t = applyEvent(t, ev("tool.completed", "b"), 3);
    expect(t.steps.map((s) => [s.callId, s.status])).toEqual([["a", "running"], ["b", "done"]]);
    expect(t.steps).toHaveLength(2);
  });
});

describe("instance notices and empty turns (QA 2026-10-29)", () => {
  const SHUTDOWN = "Gateway shutting down: this turn was interrupted and will not be run again. Send your message again once Hermes is back.";
  it("a restart boundary closes the turn as a notice, without its copy", () => {
    const turns = messagesToTurns([
      { id: 1, role: "user", content: "rm -rf ~/qa-resume && echo ok" },
      { id: 2, role: "assistant", content: "Removing it.", tool_calls: [{ id: "c1", function: { name: "terminal", arguments: "{}" } }] },
      { id: 3, role: "assistant", content: SHUTDOWN, display_kind: "failed_turn" },
    ] as never);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toMatchObject({ status: "error", notice: "interrupted", text: "Removing it." });
  });
  it("a resume prompt marks the cut-off turn resumed and its answer follows", () => {
    const turns = messagesToTurns([
      { id: 1, role: "user", content: "do it" },
      { id: 2, role: "assistant", content: SHUTDOWN },
      { id: 3, role: "user", content: "[VIXI RESUME] Vixi restarted while you were working on the user's last request" },
      { id: 4, role: "assistant", content: "Done now." },
    ] as never);
    expect(turns.map((t) => t.role)).toEqual(["user", "assistant", "assistant"]);
    expect(turns[1]).toMatchObject({ resumed: true, status: "done" });
    expect(turns[2]).toMatchObject({ text: "Done now.", status: "done" });
  });
  it("an empty reply with nothing else didn't finish, live and from history", () => {
    let t = applyEvent(assistantTurn(), { type: "assistant.completed", raw: { content: "(empty)" } } as ChatEvent);
    t = applyEvent(t, { type: "run.completed", raw: {} } as ChatEvent);
    expect(t).toMatchObject({ status: "error", text: "" });
    expect(messagesToTurns([{ id: 1, role: "user", content: "hi" }, { id: 2, role: "assistant", content: "(empty)" }] as never)[1]).toMatchObject({ status: "error", text: "" });
  });
  it("following a resume run drops the stored copy of that run (each step shows once)", () => {
    const RESUME = "[VIXI RESUME] Vixi restarted while you were working on the user's last request";
    const tool = (id: string) => ({ id, function: { name: "terminal", arguments: "{}" } });
    const stored = messagesToTurns([
      { id: 1, role: "user", content: "do it" },
      { id: 2, role: "assistant", content: "", tool_calls: [tool("c1")] },
      { id: 3, role: "tool", tool_call_id: "c1", content: "ok" },
      { id: 4, role: "assistant", content: SHUTDOWN, display_kind: "failed_turn" },
      { id: 5, role: "user", content: RESUME },
      { id: 6, role: "assistant", content: "Retrying.", tool_calls: [tool("c2")] },
    ] as never);
    const live = assistantTurn();
    const turns = alignRunStart([...stored, live], live.id, { user_message: { content: RESUME } });
    expect(turns.map((t) => t.id)).toEqual([stored[0]!.id, stored[1]!.id, live.id]);
    expect(turns[1]).toMatchObject({ resumed: true, status: "done" });
  });
  it("a second restart in the same chat: the older restart's marker and every turn after it stay", () => {
    const RESUME = "[VIXI RESUME] Vixi restarted while you were working on the user's last request";
    const tool = (id: string) => ({ id, function: { name: "terminal", arguments: "{}" } });
    const stored = messagesToTurns([
      { id: 1, role: "user", content: "old task" },
      { id: 2, role: "assistant", content: SHUTDOWN, display_kind: "failed_turn" },
      { id: 3, role: "user", content: RESUME },
      { id: 4, role: "assistant", content: "old done" },
      { id: 5, role: "user", content: "second question" },
      { id: 6, role: "assistant", content: "second answer" },
      { id: 7, role: "user", content: "new task" },
      { id: 8, role: "assistant", content: "", tool_calls: [tool("c1")] },
    ] as never);
    const live = assistantTurn();
    const turns = alignRunStart([...stored, live], live.id, { user_message: { content: RESUME } });
    expect(turns.map((t) => t.text || t.id)).toEqual(
      ["old task", stored[1]!.id, "old done", "second question", "second answer", "new task", stored[6]!.id, live.id]);
    expect(turns[6]).toMatchObject({ resumed: true, status: "done" });
    expect(turns[1]).toMatchObject({ resumed: true });
    const bare = alignRunStart([...stored.slice(0, 6), live], live.id, { user_message: { content: RESUME } });
    expect(bare.slice(0, 6)).toEqual(stored.slice(0, 6));
    expect(bare[6]).toMatchObject({ role: "assistant", resumed: true, notice: "interrupted", status: "done" });
    expect(bare[7]!.id).toBe(live.id);
  });
  it("a run a restart cut off reads as the restart notice live and after the reload", () => {
    const t = applyEvent(assistantTurn(), { type: "run.cancelled", raw: { interrupted: true, restarted: true } } as ChatEvent);
    expect(t).toMatchObject({ status: "error", notice: "interrupted" });
    expect(applyEvent(assistantTurn(), { type: "run.cancelled", raw: { interrupted: true } } as ChatEvent).status).toBe("stopped");
    // The stored boundary row wins over the live outcome; a live restart outcome carries its notice onto the stored turn.
    const stored = messagesToTurns([{ id: 1, role: "user", content: "x" }, { id: 2, role: "assistant", content: SHUTDOWN, display_kind: "failed_turn" }] as never);
    expect(keepOutcome(stored, finish(assistantTurn(), "stopped"))[1]).toMatchObject({ status: "error", notice: "interrupted" });
    const open = messagesToTurns([{ id: 1, role: "user", content: "x" }, { id: 2, role: "assistant", content: "Working." }] as never);
    expect(keepOutcome(open, t)[1]).toMatchObject({ status: "error", notice: "interrupted" });
  });
  it("an interrupted provider call's stand-in text is never the reply (live = reload)", () => {
    const stand = "Operation interrupted: waiting for model response (3.2s elapsed).";
    let t = applyEvent(assistantTurn(), { type: "assistant.completed", raw: { content: stand, interrupted: true, restarted: true } } as ChatEvent);
    t = applyEvent(t, { type: "run.cancelled", raw: { interrupted: true, restarted: true } } as ChatEvent);
    expect(t).toMatchObject({ text: "", status: "error", notice: "interrupted" });
    let stop = applyEvent(assistantTurn(), { type: "assistant.completed", raw: { content: stand, interrupted: true } } as ChatEvent);
    stop = applyEvent(stop, { type: "run.cancelled", raw: { interrupted: true } } as ChatEvent);
    expect(stop).toMatchObject({ text: "", status: "stopped" });
    const part = applyEvent(applyEvent(assistantTurn(), { type: "assistant.delta", delta: "Working on" } as ChatEvent), { type: "assistant.completed", raw: { content: stand, interrupted: true } } as ChatEvent);
    expect(part.text).toBe("Working on");
  });
  it("the pending-tool-result fallback reply is a 'didn't finish' notice with Retry, live and from history", () => {
    const NO_REPLY = "No reply: the turn stopped while a tool result was still pending. Send `continue` to let the model summarize.";
    let live = applyEvent(assistantTurn(), { type: "assistant.completed", raw: { content: NO_REPLY } } as ChatEvent);
    live = applyEvent(live, { type: "run.completed", raw: {} } as ChatEvent);
    expect(live).toMatchObject({ text: "", status: "error", notice: "partial" });
    expect(messagesToTurns([{ id: 1, role: "user", content: "go" }, { id: 2, role: "assistant", content: NO_REPLY }] as never)[1]).toMatchObject({ text: "", status: "error", notice: "partial" });
  });
  it("a killed turn (no boundary row) gets the notice from the session state", () => {
    const turns = markInterrupted(messagesToTurns([{ id: 1, role: "user", content: "do it" }] as never));
    expect(turns[1]).toMatchObject({ role: "assistant", status: "error", notice: "interrupted" });
    expect(markInterrupted(turns)).toBe(turns);
  });
});

describe("notice strings", () => {
  it("picks the device language, falls back to English", async () => {
    const { nt, noticeLocale } = await import("../components/chat/notices");
    expect(nt("restarted", "de")).toContain("Vixi");
    expect(nt("continue", "fr")).toBe("Continuer");
    expect(nt("continue", null)).toBe("Continue");
    expect(noticeLocale("zh-Hant-TW")).toBe("zh-TW");
    expect(noticeLocale("pt-PT")).toBe("pt-BR");
    expect(noticeLocale("xx")).toBeNull();
    expect(nt("wentWrong", "de")).not.toBe(nt("wentWrong", null));
  });
});

describe("device marks (which device sent each message)", () => {
  const LAPTOP = "11111111-1111-4111-8111-111111111111", PHONE = "22222222-2222-4222-8222-222222222222";
  it("reads vixi_origin from history and origin_device from run.started", () => {
    const turns = messagesToTurns([{ id: 1, role: "user", content: "a", vixi_origin: { deviceId: LAPTOP } }, { id: 2, role: "user", content: "b" }] as never);
    expect(turns.map((t) => t.fromDevice)).toEqual([LAPTOP, undefined]);
    const live = { ...assistantTurn(), id: "live" };
    expect(alignRunStart([live], "live", { user_message: { content: "hi" }, origin_device: PHONE })[0]).toMatchObject({ role: "user", fromDevice: PHONE });
  });
  it("marks only multi-device chats or messages from another device", () => {
    const u = (id: string, fromDevice?: string) => ({ id, role: "user" as const, fromDevice });
    expect([...deviceMarks([u("1", PHONE), u("2")], PHONE)]).toEqual([]);
    expect([...deviceMarks([u("1", PHONE), u("2", LAPTOP)], PHONE)]).toEqual(["1", "2"]);
  });
});

describe("a stop the person caused (sign-out, quit, update)", () => {
  const end = (raw: Record<string, unknown>) => applyEvent(assistantTurn(), { type: "run.failed", raw } as ChatEvent);
  it("is resumable and says why; a crash is resumable without blame; other failures keep Retry", () => {
    const t = end({ code: "signed_out" });
    expect(t).toMatchObject({ status: "error", notice: "interrupted", stopCause: "signed_out" });
    expect(t.error).toMatch(/signed out.*Nothing was lost/);
    expect(end({ code: "instance_restarted" })).toMatchObject({ notice: "interrupted" });
    expect(end({ code: "instance_restarted" }).stopCause).toBeUndefined();
    expect(end({ code: "agent_error", error: "boom" }).notice).toBeUndefined();
    expect(markInterrupted(messagesToTurns([{ id: 1, role: "user", content: "x" }] as never), "app_restarted")[1]).toMatchObject({ stopCause: "app_restarted" });
    expect(applyEvent(assistantTurn(), { type: "run.cancelled", raw: { restarted: true, stop_reason: "app_quit" } } as ChatEvent).stopCause).toBe("app_quit");
  });
});

describe("run failure codes (BUG-DEV-4)", () => {
  it("a known code shows its plain text; agent_error and unknown codes keep the server words", () => {
    expect(runError({ code: "node_offline", error: "x" })).toBe("Your computer went offline.");
    expect(runError({ code: "instance_restarted" })).toBe("Vixi restarted while working. Press Continue to pick up where it left off.");
    expect(runError({ code: "agent_error", error: "model exploded" })).toBe("model exploded");
    expect(runError({ code: "agent_error" })).toBe("Something went wrong.");
    expect(runError({ code: "new_code", error: "Server says no." })).toBe("Server says no.");
    expect(runError({})).toBe("The run failed.");
  });
  it("a stream that ended without a terminal event is an error with Retry, never done", () => {
    let t = assistantTurn();
    t = applyEvent(t, { type: "tool.started", name: "computer_use", raw: {} });
    const lost = lostTurn(t);
    expect(lost.status).toBe("error");
    expect(lost.error).toContain("connection closed");
    expect(lost.steps[0]!.status).toBe("failed");
    expect(lostTurn(finish(t, "done")).status).toBe("done"); // an ended turn is left alone
  });
});
