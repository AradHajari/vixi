// The root chat's approval card for upstream's always-ask write guard (AGENTS.md / CLAUDE.md / SOUL.md / .cursorrules):
// it names the file, says why it waits for the person, shows no shell command and never offers a wider grant. Server
// render with the real English strings (apps/app-assets/messages/app/en.json).
import { describe, expect, it } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { shapeApprovalRequest } from "@hermes/protocol";
import { I18nProvider } from "../../i18n/provider";
import type { Messages } from "../../../lib/i18n/format";
import type { UiApproval } from "../../../lib/chat";
import en from "../../../../../../apps/app-assets/messages/app/en.json";
import { ApprovalCard } from "./approval-card";
import { TimerPill } from "./answer-timer";

const html = (el: ReactElement) => renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages: en as unknown as Messages, children: el }));
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const WHY = "Changes Vixi’s instructions — needs your answer";
const PROTECTED = "Write to protected agent-instruction file(s): AGENTS.md. These files steer future agent behavior; approval is always required (not bypassed by auto-approve).";

const approval = (o: Record<string, unknown>): UiApproval => {
  const s = shapeApprovalRequest(o);
  return { runId: "run_1", requestId: "req_1", command: String(s.command ?? ""), description: String(s.description ?? ""),
    choices: (s.choices as UiApproval["choices"]) ?? ["once", "deny"], what: s.what as UiApproval["what"], state: "pending" };
};
const card = (a: UiApproval, autoChat = false) => html(createElement(ApprovalCard, { a, autoChat, onAnswer: () => undefined }));

describe("protected instruction-file write (root card)", () => {
  const a = approval({ command: "<write to AGENTS.md>", description: PROTECTED, pattern_key: "protected_instruction_file", choices: ["once", "deny"] });
  it("names the file, says why it waits, no command block", () => {
    const h = card(a);
    expect(h).toMatch(/data-testid="approval-headline"[^>]*>Edit ⁦AGENTS\.md⁩</);
    expect(text(h)).toContain(WHY);
    expect(text(h)).not.toContain("Run a command");
    expect(h).not.toContain('data-testid="approval-command"');
    expect(h).not.toContain("&lt;write to");
    expect(h).toContain(`aria-label="${WHY}: Edit ⁦AGENTS.md⁩"`.replace("’", "’"));
  });
  it("Allow once / Deny only, whatever the chat or the choices offer", () => {
    for (const x of [card(a), card(a, true), card({ ...a, choices: ["once", "session", "always", "deny"] }, true)]) {
      expect(x).toContain('data-testid="approval-allow"');
      expect(x).not.toMatch(/data-testid="approval-(auto|always|session)"/);
    }
  });
  it("other cards keep their command, kicker and wider grant", () => {
    const h = card(approval({ command: "pip install requests", description: "install software", choices: ["once", "session", "deny"] }));
    expect(text(h)).not.toContain("Run a command");   // the title says it; no second line repeating it
    expect(h).toContain('data-testid="approval-command"');
    expect(h).toContain('data-testid="approval-session"');
  });
});

describe("the instructions floor on the timer badge", () => {
  it("waits for you and says why", () => {
    const h = html(createElement(TimerPill, { view: { seconds: 0, total: 20, paused: false, floor: "instructions", kind: "approval" } }));
    expect(h).toContain('data-testid="timer-waits"');
    expect(text(h)).toContain("Waits for you");
    expect(h).toContain(`title="${WHY}."`);
  });
});

describe("a helper's ask that a person answered on another screen (S12 check d)", () => {
  const helper = { runId: "run_1", memberId: "sa-0-x", goal: "Tidy scratch folders", node: null, childSessionId: null };
  const ask = (state: UiApproval["state"], extra: Partial<UiApproval> = {}) =>
    ({ ...approval({ command: "rm -rf /tmp/x", description: "delete" }), helper, state, ...extra }) as UiApproval;
  it("arrives answered (the journal fills the thread after the root turn): 'Answered on another screen', not 'Allowed once'", () => {
    for (const state of ["approved", "denied", "always"] as const) {
      const h = card(ask(state));
      expect(h).toContain('data-state="elsewhere"');
      expect(text(h)).toContain("Answered on another screen");
      expect(text(h)).not.toMatch(/Allowed once|Denied/);
    }
  });
  it("the timer's and Auto's answers keep their own words", () => {
    expect(text(card(ask("auto")))).not.toContain("Answered on another screen");
    expect(text(card(ask("timer", { timerAfter: 20 })))).not.toContain("Answered on another screen");
  });
  it("an allowed card that arrives answered (Auto, the timer, history) draws nothing; a denied one is one line", () => {
    for (const state of ["approved", "auto", "timer", "always"] as const) {
      expect(card({ ...approval({ command: "ls", description: "list" }), state } as UiApproval)).toBe("");
    }
    const h = card({ ...approval({ command: "ls", description: "list" }), state: "denied" } as UiApproval);
    expect(h).toContain('data-state="denied"');
    expect(text(h)).toContain("Denied");
    expect(h).not.toContain("vc-foot");
  });
});
