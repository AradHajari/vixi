// A helper's approval ask: who asks and where (the tree path), every state of the card, and the "one place it shows"
// rule's pure parts. Server render with the real English strings (apps/app-assets/messages/app/en.json).
import { describe, expect, it } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { emptySwarm, inSubtree, subtreeIds, type ResolvedAsk, type StoredApproval, type SwarmState, type UiSwarmApproval } from "@hermes/client";
import { I18nProvider } from "../../../i18n/provider";
import type { Messages } from "../../../../lib/i18n/format";
import en from "../../../../../../../apps/app-assets/messages/app/en.json";
import { readFileSync } from "node:fs";
import { CmdText, HelperApprovalView, coderAskTitle, askHeadline, askOutcome, askTimerView, storedAsk, storedOutcome, type AskOutcome } from "./helper-approval-card";
import { answeredElsewhere } from "./answer";
import { askPath, foldEnds, foldPath } from "../team/helper-path";

const html = (el: ReactElement) => renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages: en as unknown as Messages, children: el }));
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

const ASK: UiSwarmApproval & { runId: string } = {
  runId: "run_ab12cd", request_id: "req_1", member_id: "m_3", goal: "Check prices on three airline sites", node: null,
  command: "rm -rf ~/qa-victim", description: "Helper “Check prices” on Vixi’s cloud: recursive delete",
  path: [
    { member_id: "m_1", goal: "Research flights to Lisbon" },
    { member_id: "m_2", goal: "Compare fares" },
    { member_id: "m_3", goal: "Check prices on three airline sites" },
  ],
  depth: 3, at: 1,
};
const card = (outcome: AskOutcome, over: Partial<typeof ASK> = {}, compact = false) =>
  html(createElement(HelperApprovalView, { a: { ...ASK, ...over }, outcome, compact, timer: outcome.state === "pending" ? { seconds: 14, total: 20, paused: false, floor: null, kind: "approval" } : null }));

describe("askPath / foldPath", () => {
  it("builds Vixi › … › the asker from the store's parents", () => {
    const s: SwarmState = emptySwarm();
    const m = (id: string, parentId: string | null, goal: string) => ({ id, runId: "run_ab12cd", kind: "child", parentId, goal, status: "running", steps: [] } as never);
    s.runs.run_ab12cd = { id: "run_ab12cd", members: { m_1: m("m_1", null, "Research flights"), m_2: m("m_2", "m_1", "Compare fares"), m_3: m("m_3", "m_2", "Check prices") }, approvals: [], resolved: {} } as never;
    const p = askPath(s, "Vixi", "run_ab12cd", "m_3");
    expect(p.map((x) => x.name)).toEqual(["Vixi", "Research flights", "Compare fares", "Check prices"]);
    expect(p.map((x) => x.key)).toEqual(["root", "run_ab12cd:m_1", "run_ab12cd:m_2", "run_ab12cd:m_3"]);
    expect(foldPath(p).map((x) => x.name)).toEqual(["Vixi", "…", "Compare fares", "Check prices"]);
    expect(foldPath(p, true).map((x) => x.name)).toEqual(["Vixi", "…", "Check prices"]);
    expect(foldPath(p.slice(0, 3)).map((x) => x.name)).toEqual(["Vixi", "Research flights", "Compare fares"]);
    // Too long for its line: only the ends show, the folded middle keeps every name for its title; nothing left to fold
    // returns the same path (the card then never measures it).
    const ends = foldEnds(p.slice(0, 3));
    expect(ends.map((x) => x.name)).toEqual(["Vixi", "…", "Compare fares"]);
    expect(ends[1]!.key).toBeNull();
    expect(ends[1]!.full).toBe(p[1]!.full);
    expect(foldEnds(foldPath(p)).map((x) => x.name)).toEqual(["Vixi", "…", "Check prices"]);
    const folded = foldPath(p, true);
    expect(foldEnds(folded)).toBe(folded);
    expect(foldEnds(p.slice(0, 2))).toEqual(p.slice(0, 2));
  });
  it("falls back to the wire path, then to the goal line (with … when deeper)", () => {
    expect(askPath(emptySwarm(), "Vixi", "run_ab12cd", "m_3", ASK).map((x) => x.name)).toEqual(["Vixi", "Research flights to Lisbon", "Compare fares", "Check prices on three airline sites"]);
    expect(askPath(emptySwarm(), "Vixi", "run_ab12cd", "m_3", { goal: "Check prices", depth: 1 }).map((x) => x.name)).toEqual(["Vixi", "Check prices"]);
    expect(askPath(emptySwarm(), "Vixi", "run_ab12cd", "m_3", { goal: "Check prices", depth: 3 }).map((x) => x.name)).toEqual(["Vixi", "…", "Check prices"]);
  });
});

describe("askOutcome", () => {
  const r = (state: ResolvedAsk["state"], extra: Partial<ResolvedAsk> = {}): ResolvedAsk => ({ state, at: 1, ...extra });
  it("open → pending, sending while busy, gone with no word → answered elsewhere", () => {
    expect(askOutcome(true, null, null, null).state).toBe("pending");
    expect(askOutcome(true, null, null, "once").state).toBe("sending");
    expect(askOutcome(false, null, null, null).state).toBe("elsewhere");
  });
  it("the store's word wins; a snapshot drop never hides what this screen sent", () => {
    expect(askOutcome(true, r("denied"), null, null, true).state).toBe("denied");
    expect(askOutcome(false, r("allowed", { via: "timer" }), null, null)).toMatchObject({ state: "allowed", via: "timer" });
    expect(askOutcome(false, r("answered", { choice: "deny" }), null, null, true).state).toBe("denied");
    expect(askOutcome(false, r("answered"), null, null).state).toBe("elsewhere");
    expect(askOutcome(false, r("elsewhere"), { state: "allowed", choice: "session" }, null)).toMatchObject({ state: "allowed", choice: "session" });
    expect(askOutcome(false, r("expired"), { state: "allowed", choice: "once" }, null).state).toBe("expired");
    expect(askOutcome(true, null, { state: "elsewhere" }, null).state).toBe("elsewhere");
  });
  it("a person's answer no view here sent reads 'answered on another screen'; this screen's, the timer's and Auto's keep their words", () => {
    // Another screen allowed / denied it (swarm.ask.done or approval.responded, nothing sent from here).
    expect(askOutcome(false, r("allowed", { choice: "once", via: "swarm" }), null, null).state).toBe("elsewhere");
    expect(askOutcome(false, r("answered", { choice: "deny", via: "chat" }), null, null).state).toBe("elsewhere");
    // Sent here: by this card (local / still busy when the event lands) or by another view on this screen (`here`).
    expect(askOutcome(false, r("allowed", { choice: "once", via: "swarm" }), { state: "allowed", choice: "once" }, null)).toMatchObject({ state: "allowed", choice: "once" });
    expect(askOutcome(false, r("allowed", { choice: "once", via: "swarm" }), null, "once").state).toBe("allowed");
    expect(askOutcome(false, r("allowed", { choice: "session", via: "chat" }), null, null, true)).toMatchObject({ state: "allowed", choice: "session" });
    expect(askOutcome(false, r("allowed", { via: "timer" }), null, null).state).toBe("allowed");
    expect(askOutcome(false, r("allowed", { via: "auto" }), null, null).state).toBe("allowed");
    expect(askOutcome(false, r("expired"), null, null).state).toBe("expired");
  });
  it("answeredElsewhere: only a person's answer, only when nothing here sent it (the root chat's card uses it too)", () => {
    expect(answeredElsewhere({ human: true, via: "swarm", here: false })).toBe(true);
    expect(answeredElsewhere({ human: true, via: null, here: false })).toBe(true);
    expect(answeredElsewhere({ human: true, via: "swarm", here: true })).toBe(false);
    expect(answeredElsewhere({ human: true, via: "timer", here: false })).toBe(false);
    expect(answeredElsewhere({ human: true, via: "auto", here: false })).toBe(false);
    expect(answeredElsewhere({ human: false, via: "swarm", here: false })).toBe(false);
  });
});

describe("who asks (words, not a breadcrumb)", () => {
  it("a pending card says who asks in one quiet line (the asker's short name), never 'Helper  Vixi › …'", () => {
    const h = card({ state: "pending" });
    expect(h).toContain('data-testid="ask-from"');
    expect(text(h)).toContain("From Check prices on three airline sites");
    expect(h).not.toContain('data-testid="helper-path"');
    expect(text(h)).not.toMatch(/Vixi ›|Helper/);
  });
});

describe("HelperApprovalView", () => {
  it("pending: what in plain words, who asks, the command, the countdown, Deny / Allow once + Allow for this chat", () => {
    const h = card({ state: "pending" });
    const tx = text(h);
    expect(h).toContain('data-state="pending"');
    expect(tx).toContain("Recursive delete");
    expect(tx).not.toContain("Run a command");   // the title says it; no second line repeating it
    expect(tx).toContain("From Check prices on three airline sites");
    expect(h).toContain('data-testid="helper-approval-command"');
    expect(tx).toContain("Allowing in 14 s");
    expect(h).toContain('data-testid="helper-approval-deny"');
    expect(h).toContain('data-testid="helper-approval-once"');
    expect(h).toContain('data-testid="helper-approval-session"');
    expect(h).not.toContain('data-testid="helper-approval-result"');
  });
  it("a hold or sensitive card never offers Allow for this chat; hold swaps Allow for the hold button", () => {
    expect(card({ state: "pending" }, { sensitive: true })).not.toContain('data-testid="helper-approval-session"');
    const h = card({ state: "pending" }, { hold: true });
    expect(h).not.toContain('data-testid="helper-approval-once"');
    expect(text(h)).toContain("Hold to allow once");
  });
  it("no command: the headline alone, no repeated sub line", () => {
    const tx = text(card({ state: "pending" }, { command: "", description: "Helper “x” on y: send the email to the team", what: null }));
    expect(tx).toContain("Send the email to the team");
    expect(tx).not.toContain("needs your OK");
  });
  it("a long command shows its first lines and a Show all", () => {
    const h = card({ state: "pending" }, { command: "cat > a.py <<EOF\n1\n2\n3\n4\nEOF" });
    expect(h).toContain("vc-cmd-more");
    expect(h).not.toMatch(/>4\n/);
  });
  it("an allowed ask that this screen never saw waiting is not drawn at all (the step it allowed is in the transcript)", () => {
    for (const o of [{ state: "allowed", choice: "once", via: "user" }, { state: "allowed", choice: "session", via: "user" }, { state: "allowed", via: "timer", afterS: 20 }, { state: "allowed", via: "auto" }] as AskOutcome[]) {
      expect(card(o)).toBe("");
    }
  });
  it.each([
    [{ state: "denied" }, "Denied"],
    [{ state: "expired" }, "This approval expired"],
    [{ state: "elsewhere" }, "Answered on another screen"],
  ] as Array<[AskOutcome, string]>)("%o is one quiet line reading %s, not a card", (o, want) => {
    const h = card(o);
    expect(h).toContain(`data-state="${o.state}"`);
    expect(h).toContain('class="ct-line"');
    expect(h).not.toContain("vc-foot");
    expect(h).not.toContain('data-testid="helper-approval-deny"');
    expect(text(h)).toContain(want);
    expect(text(h)).toContain("Recursive delete");   // what it was about, once, in the line
    expect(h).not.toContain('data-testid="helper-approval-command"');
  });
  it("expired: the root card's recovery, \"Ask again\", in the result row (when someone can take it); never on other states", () => {
    const again = { onClick: () => undefined, busy: false };
    const h = html(createElement(HelperApprovalView, { a: ASK, outcome: { state: "expired" }, askAgain: again }));
    expect(h).toContain('data-testid="helper-approval-ask-again"');
    expect(text(h)).toMatch(/This approval expired.*Ask again/);
    expect(card({ state: "expired" })).not.toContain("helper-approval-ask-again");
    expect(html(createElement(HelperApprovalView, { a: ASK, outcome: { state: "denied" }, askAgain: again }))).not.toContain("helper-approval-ask-again");
    const busy = html(createElement(HelperApprovalView, { a: ASK, outcome: { state: "expired" }, askAgain: { ...again, busy: true } }));
    expect(busy).toMatch(/data-testid="helper-approval-ask-again"[^>]*disabled|disabled[^>]*data-testid="helper-approval-ask-again"/);
  });
  it("sending: buttons disabled, a spinner in the one pressed", () => {
    const h = card({ state: "sending", choice: "deny" });
    expect(h).toMatch(/data-testid="helper-approval-deny"[^>]*disabled|disabled[^>]*data-testid="helper-approval-deny"/);
    expect(h).toContain("Sending");
  });
  it("compact (pinned): head + who asks + Deny / Allow, no command, no checkbox, no device chip", () => {
    const h = card({ state: "pending" }, {}, true);
    expect(h).toContain("ask-card vx-rise is-compact");
    expect(h).toContain('class="ask-row"');
    expect(text(h)).toContain("From Check prices on three airline sites");
    expect(h).not.toContain('data-testid="helper-approval-command"');
    expect(h).not.toContain('data-testid="helper-approval-session"');
    expect(h).not.toContain('data-testid="swarm-device"');
  });
  it("headline: the server's plain `what` (localised) first, then the description without the helper prefix", () => {
    const t = (k: string, v?: Record<string, string | number>) => (k === "what.deleteAt" ? `Delete ${v?.target}` : k);
    // The target (a path, command or URL) is an LTR isolate, so "حذف ./build" never reads "build/. حذف".
    expect(askHeadline({ what: { id: "deleteAt", target: "~/qa" } as never, description: "x", command: "rm" }, t)).toBe("Delete \u2066~/qa\u2069");
    expect(askHeadline({ what: null, description: "Helper “A” on Mac: recursive delete", command: "rm" }, t)).toBe("Recursive delete");
    expect(askHeadline({ what: "recursive delete", description: "x", command: "rm -rf ./dist" }, t)).toBe("Recursive delete");
    expect(askHeadline({ description: "", command: "rm -rf x" }, t)).toBe("rm -rf x");
  });
});

describe("a protected instruction-file write (AGENTS.md, CLAUDE.md…): the person's one-operation card", () => {
  const WHY = "Changes Vixi’s instructions — needs your answer";
  const raw = "Write to protected agent-instruction file(s): CLAUDE.md. These files steer future agent behavior; approval is always required (not bypassed by auto-approve).";
  const over = { command: "<write to CLAUDE.md>", description: `Helper “Check prices” on Mac mini: ${raw}`, what: { id: "changeInstructions", target: "CLAUDE.md" } as never, choices: ["once", "deny"] };
  const waits = { seconds: 0, total: 20, paused: false, floor: "instructions", kind: "approval" } as const;
  it("names the file, says why it waits (never a countdown), no command block, Allow once / Deny only", () => {
    const h = html(createElement(HelperApprovalView, { a: { ...ASK, ...over }, outcome: { state: "pending" }, timer: waits }));
    const tx = text(h);
    expect(h).toMatch(/data-testid="helper-approval-headline"[^>]*>Edit \u2066CLAUDE\.md\u2069</);
    expect(tx).toContain(WHY);
    expect(tx).not.toContain("Run a command");
    expect(tx).toContain("Waits for you");
    expect(h).not.toContain('data-testid="timer-pill"');
    expect(h).not.toContain('data-testid="helper-approval-command"');
    expect(h).not.toContain('data-testid="helper-approval-session"');
    expect(h).toContain('data-testid="helper-approval-once"');
    expect(h).toContain('data-testid="helper-approval-deny"');
    expect(h).toContain(`aria-label="${WHY}: Edit \u2066CLAUDE.md\u2069 · `);
    // a snapshot row without `choices` still never offers the wider grant
    expect(html(createElement(HelperApprovalView, { a: { ...ASK, ...over, choices: undefined }, outcome: { state: "pending" }, timer: waits }))).not.toContain('data-testid="helper-approval-session"');
  });
  it("pinned (compact): the file and the path, no command", () => {
    const h = html(createElement(HelperApprovalView, { a: { ...ASK, ...over }, outcome: { state: "pending" }, timer: waits, compact: true }));
    expect(text(h)).toContain("Edit");
    expect(h).not.toContain('data-testid="helper-approval-command"');
    expect(h).not.toContain("&lt;write to");
  });
});

describe("helper approval countdown (SWARM §14.1: counts only while a screen shows it)", () => {
  const view = (timer: object | null) => html(createElement(HelperApprovalView, { a: ASK, outcome: { state: "pending" } as AskOutcome, timer: timer as never }));
  it("a running clock reads Allowing in N s, never Paused while you read", () => {
    const h = view({ seconds: 14, total: 20, paused: false, floor: null, kind: "approval" });
    expect(text(h)).toContain("Allowing in 14 s");
    expect(text(h)).not.toContain("Paused while you read");
  });
  it("no screen counting (timer_ends_at null): Waits for you, no countdown", () => {
    const h = view({ seconds: 0, total: 0, paused: false, floor: null, kind: "approval", waits: true });
    expect(h).toContain('data-testid="timer-waits"');
    expect(h).not.toContain('data-testid="timer-pill"');
    expect(text(h)).toContain("Waits for you");
  });
});

describe("helper approval countdown follows the live timer, not a stale end time (askTimerView)", () => {
  const NOW = 1_700_000_000_000;
  const running = (seconds: number) => ({ seconds, total: 20, paused: false, floor: null, kind: "helper_approval" as const });
  it("before the first timer read: counts down from timer_ends_at; null = waits; unknown = nothing yet", () => {
    expect(askTimerView(true, { ready: false, view: null }, NOW / 1000 + 12, NOW)).toMatchObject({ seconds: 12 });
    expect(askTimerView(true, { ready: false, view: null }, null, NOW)).toMatchObject({ waits: true });
    expect(askTimerView(true, { ready: false, view: null }, undefined, NOW)).toBeNull();
  });
  it("once read: the server's relative time wins over a stale or skewed timer_ends_at", () => {
    // (a) the clock paused while nobody saw it: the stored end time says 0 s, the server says it waits.
    expect(askTimerView(true, { ready: true, view: { ...running(0), waits: true } }, NOW / 1000 - 5, NOW)).toMatchObject({ waits: true });
    // (b) "Answer for me" turned off: no view → waits, never "Allowing in 0 s".
    expect(askTimerView(true, { ready: true, view: null }, NOW / 1000 + 3, NOW)).toMatchObject({ waits: true });
    // (c) a device clock 60 s behind: the end time would say 80 s; the server's 20 s is shown.
    expect(askTimerView(true, { ready: true, view: running(20) }, NOW / 1000 + 80, NOW)).toMatchObject({ seconds: 20 });
  });
  it("answered: nothing; a floor: the provider's floor view", () => {
    expect(askTimerView(false, { ready: true, view: running(9) }, null, NOW)).toBeNull();
    expect(askTimerView(true, { ready: true, view: { ...running(0), floor: "money" as never } }, NOW / 1000 + 9, NOW)).toMatchObject({ floor: "money" });
  });
});

describe("a card's command keeps each word whole (no break after --)", () => {
  it("one box per word, the spaces and line breaks between them as they were", () => {
    const cmd = "npm run build -- --verbose\n  && rm -rf ./dist";
    const html = renderToStaticMarkup(createElement("pre", null, createElement(CmdText, { text: cmd })));
    expect(html).toContain('<span class="vc-tok">--verbose</span>');
    expect(html).toContain('<span class="vc-tok">./dist</span>');
    expect(html.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&")).toBe(cmd);
    expect(renderToStaticMarkup(createElement(CmdText, { text: "  ls  " }))).toBe('  <span class="vc-tok">ls</span>  ');
  });
});

describe("a parent helper's chat shows its sub-helpers' cards (storedAsk, subtree)", () => {
  const stored = (over: Record<string, unknown> = {}): StoredApproval => ({
    approval: {
      runId: "api_run_1", requestId: "req_9", command: "rm -rf /opt/data/cache/scratch/qa-alpha", description: "recursive delete", choices: ["once", "session", "deny"],
      helper: { runId: "run_ab12cd", memberId: "m_2", goal: 'You are "Tidy scratch folders". Use the terminal.', node: null, childSessionId: null },
    },
    at: 1_795_103_500_000, answer: { choice: "once", via: "user", afterS: null }, expired: false, ...over,
  } as StoredApproval);
  it("a journaled answered helper card becomes the store's row and reads how it ended, as the root chat's reload does", () => {
    const x = storedAsk(stored())!;
    expect(x.a).toMatchObject({ request_id: "req_9", member_id: "m_2", swarm_run_id: "run_ab12cd", command: "rm -rf /opt/data/cache/scratch/qa-alpha", at: 1_795_103_500_000 });
    expect(storedOutcome(x)).toMatchObject({ state: "allowed", choice: "once" });
    expect(storedOutcome(storedAsk(stored({ answer: { choice: "deny", via: "user", afterS: null } }))!).state).toBe("denied");
    expect(storedOutcome(storedAsk(stored({ answer: { choice: "once", via: "timer", afterS: 20 } }))!)).toMatchObject({ state: "allowed", via: "timer", afterS: 20 });
    expect(storedOutcome(storedAsk(stored({ answer: null, expired: true }))!).state).toBe("expired");
    // Open cards are the store's (live, answerable); the root turn's own cards are not a helper's.
    expect(storedAsk(stored({ answer: null }))).toBeNull();
    expect(storedAsk({ ...stored(), approval: { ...stored().approval, helper: undefined } })).toBeNull();
  });
  it("renders the same card, answered, with the helper's short name in its path (never “You are …”)", () => {
    const x = storedAsk(stored())!;
    const h = text(html(createElement(HelperApprovalView, { a: { ...x.a, runId: "run_ab12cd" }, outcome: storedOutcome(x) })));
    expect(h).toBe("");   // allowed and never seen waiting: nothing left to say
    const denied = storedAsk(stored({ answer: { choice: "deny", via: "user", afterS: null } }))!;
    const d = text(html(createElement(HelperApprovalView, { a: { ...denied.a, runId: "run_ab12cd" }, outcome: storedOutcome(denied) })));
    expect(d).toContain("Denied");
    expect(d).not.toMatch(/You are/);
  });
  it("the subtree: a helper, its helpers and theirs (by parent links), else by the ask's own tree path", () => {
    const m = (id: string, parentId: string | null) => ({ id, parentId });
    const run = { members: { a: m("a", null), b: m("b", "a"), c: m("c", "b"), d: m("d", null), e: m("e", "d") } };
    expect([...subtreeIds(run, "a")].sort()).toEqual(["a", "b", "c"]);
    expect([...subtreeIds(run, "b")].sort()).toEqual(["b", "c"]);
    expect([...subtreeIds(run, "c")]).toEqual(["c"]);
    const ids = subtreeIds(run, "a");
    expect(inSubtree(ids, "a", { member_id: "c" })).toBe(true);
    expect(inSubtree(ids, "a", { member_id: "e" })).toBe(false);
    // Not in the store yet (a snapshot still loading): the ask's path says who is above it.
    expect(inSubtree(ids, "a", { member_id: "z", path: [{ member_id: "a" }, { member_id: "z" }] })).toBe(true);
  });
});

describe("a coding agent's own ask in plain words", () => {
  const t = (k: string, v?: Record<string, string | number>) => ({ "coder.runCommand": `${v?.agent} wants to run a command`, "coder.editFile": `${v?.agent} wants to change a file`, "coder.useTool": `${v?.agent} wants your OK to continue`, "coder.agent": "This helper" } as Record<string, string>)[k] ?? k;
  it("'Bash wants to run' becomes 'Claude Code wants to run a command'", () => {
    expect(coderAskTitle("Bash wants to run", "coder:claude_code-1", t)).toBe("Claude Code wants to run a command");
    expect(coderAskTitle("Write wants to run", "coder:claude_code-1", t)).toBe("Claude Code wants to change a file");
    expect(coderAskTitle("Bash wants to run", "coder:codex-2", t)).toBe("Codex wants to run a command");
    expect(coderAskTitle("WebFetch wants to run", "coder:x", t)).toBe("This helper wants your OK to continue");
    expect(coderAskTitle("Bash wants to run", "m_1", t)).toBe("This helper wants to run a command");
    expect(coderAskTitle("recursive delete", "coder:claude_code-1", t)).toBeNull();
    expect(askHeadline({ description: "Bash wants to run", command: "ls", member_id: "coder:claude_code-1" }, t)).toBe("Claude Code wants to run a command");
  });
});
