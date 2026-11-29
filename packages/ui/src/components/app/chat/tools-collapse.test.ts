// Regression (owner, 2026-11-23): finished steps and commands fold into one-line summaries, also while the turn is still
// working; only the running command stays a card, and the live group's rows are not open by default.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n/provider";
import messages from "../../../../../../apps/app-assets/messages/app/en.json";
vi.mock("../workspace/context", async (orig) => ({ ...(await orig<object>()), useWorkspace: () => ({ focusCall: () => {} }) }));

const { ToolGroup, settlesWhenDone, commandFirstLine, commandOutcome, splitCommands, tallyGroup } = await import("./tools");

const term = (id: string, status: string, cmd: string) => ({ id, name: "terminal", args: { command: cmd }, status, startedAt: 1000, ...(status === "running" ? {} : { endedAt: 3000 }), result: status === "running" ? undefined : { text: "out", json: { exit_code: status === "failed" ? 1 : 0 } } });
const step = (id: string, status: string) => ({ id, name: "web_search", args: { query: "x" }, status, startedAt: 1000, endedAt: 2000 });

function html(calls: unknown[], live: boolean, last: boolean) {
  return renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages, children: createElement(ToolGroup, { calls: calls as never, turnCalls: calls as never, live, last }) }));
}

describe("tool group auto-collapse", () => {
  it("a live group keeps finished steps folded behind the line", () => {
    const h = html([step("a", "done"), step("b", "failed"), step("c", "done")], true, true);
    expect(h).toContain('data-testid="steps-line"');
    expect(h).toMatch(/data-testid="steps-line"[^>]*>|aria-expanded="false"[^>]*data-testid="steps-line"/);
    expect(h).not.toMatch(/aria-expanded="true"[^>]*data-testid="steps-line"|data-testid="steps-line"[^>]*aria-expanded="true"/);
  });
  const lines = (h: string) => (h.match(/data-testid="command-line"/g) ?? []).length;
  const cards = (h: string) => (h.match(/data-testid="terminal-card"/g) ?? []).length;
  it("a finished command is ONE collapsed line, never a card (1 command)", () => {
    const h = html([term("t1", "done", "ls -la")], false, false);
    expect(lines(h)).toBe(1);
    expect(cards(h)).toBe(0);
    expect(h).toContain("Ran a command");
    expect(h).toContain("ls -la");
    expect(h).toContain('aria-expanded="false"');
  });
  it("2+ finished commands fold behind ONE summary line (\"Ran 2 commands · 1 failed\"), rows inside, no card", () => {
    const h = html([term("t1", "done", "ls"), term("t2", "failed", "cat x")], false, false);
    expect((h.match(/data-testid="steps-line"/g) ?? []).length).toBe(1);
    expect(h).toContain("Ran 2 commands");
    expect(h).toContain("1 failed");
    expect(cards(h)).toBe(0);
  });
  it("5 and 20 finished commands are one folded line, with the failures counted", () => {
    for (const n of [5, 20]) {
      const calls = Array.from({ length: n }, (_, i) => term(`t${i}`, i === 1 ? "failed" : "done", `echo ${i}`));
      const h = html(calls, false, false);
      expect(h).toContain('data-folded="true"');
      expect(h).toContain(`Ran ${n} commands`);
      expect(h).toContain("1 failed");
      expect(cards(h)).toBe(0);
    }
  });
  it("commands and other steps share one line: commands counted first, then what else was done", () => {
    const h = html([term("t1", "done", "ls"), step("s1", "done"), term("t2", "done", "pwd")], false, false);
    expect((h.match(/data-testid="steps-line"/g) ?? []).length).toBe(1);
    expect(h).toMatch(/Ran 2 commands and searched/i);
  });
  it("while the turn works only the running command is a card; the finished ones fold into the line", () => {
    const h = html([term("t1", "done", "ls"), term("t2", "failed", "cat x"), term("t3", "running", "sleep 9")], true, true);
    expect(cards(h)).toBe(1);
    expect(h).toContain("Ran 2 commands");
    expect(h).toContain("sleep 9");
  });
  it("never shows the mascot: the live line is the plain spinner", () => {
    const h = html([step("a", "done"), step("b", "running")], true, true);
    expect(h).toContain('data-s="running"');
    expect(h).not.toMatch(/mascot|vixi-mascot|ct-line-vixi/);
  });
  it("tallyGroup counts commands, other steps, failures and stops (pure)", () => {
    const calls = [term("a", "done", "x"), term("b", "failed", "y"), step("s", "failed"), { ...step("u", "failed"), stopped: true }] as never[];
    const r = tallyGroup(calls, (c: { name: string }) => c.name === "terminal");
    expect(r.commands).toBe(2);
    expect(r.others.length).toBe(2);
    expect(r.failed).toBe(2);
    expect(r.stopped).toBe(1);
  });
  it("a heredoc shows its first line and an ellipsis only; the command text appears once", () => {
    const cmd = "cat > test_is_odd.py <<EOF\nimport pytest\ndef test_odd():\n    assert True\nEOF";
    const h = html([term("t1", "done", cmd)], false, false);
    expect(h).toContain("cat &gt; test_is_odd.py &lt;&lt;EOF …");
    expect(h).not.toContain("import pytest");
    expect((h.match(/test_is_odd\.py/g) ?? []).length).toBe(1);
  });
  it("commandFirstLine, commandOutcome and splitCommands (pure)", () => {
    expect(commandFirstLine("  \n echo a \n echo b")).toEqual({ text: "echo a", more: true });
    expect(commandFirstLine("echo a")).toEqual({ text: "echo a", more: false });
    expect(commandFirstLine("x".repeat(200)).text.length).toBe(90);
    expect(commandOutcome(term("a", "done", "x") as never, { state: "denied" })).toBe("denied");
    expect(commandOutcome(term("a", "done", "x") as never)).toBe("done");
    expect(commandOutcome(term("a", "failed", "x") as never)).toBe("failed");
    const calls = [term("a", "running", "x"), term("b", "done", "y"), term("c", "done", "z")] as never[];
    const sp = splitCommands(calls, new Map([["c", { state: "pending" }]]));
    expect(sp.active.map((c: { id: string }) => c.id)).toEqual(["a", "c"]);
    expect(sp.done.map((c: { id: string }) => c.id)).toEqual(["b"]);
  });
  it("the command list closes again when the turn finishes, whatever the person opened while it ran", () => {
    expect(settlesWhenDone(true, false)).toBe(true);
    expect(settlesWhenDone(true, true)).toBe(false);    // still working: a choice stays
    expect(settlesWhenDone(false, false)).toBe(false);  // already finished: opening it later is the person's choice
  });

  it("a lone finished command renders .ct-cmd directly inside .ct-steps (full width, never squeezed by an outer .ct-line-row)", () => {
    const h = html([term("t1", "done", "ls -la")], false, false);
    expect(h).toContain('<div class="ct-steps vx-rise"');
    expect(h).toContain('><div class="ct-cmd" data-testid="command-line"');
    expect(h).not.toContain('<div class="ct-line-row"><div class="ct-cmd"');
  });
});
