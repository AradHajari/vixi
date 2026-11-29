import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "../../i18n/provider";
import messages from "../../../../../../apps/app-assets/messages/app/en.json";
import { SignInNote } from "./sign-in-note";
import { withLocalConnect } from "./api";
import type { AgentsApi, SignInPhase } from "./types";

const render = (phase: SignInPhase, terminal = true) =>
  renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages, children: createElement(SignInNote, { agent: "Antigravity", phase, onRetry: () => {}, onTerminal: terminal ? () => {} : undefined }) }));

describe("SignInNote card states", () => {
  it("starting: says at once that the browser is opening", () => {
    const html = render({ kind: "starting" });
    expect(html).toContain("Opening your browser to sign in to Antigravity…");
    expect(html).toContain('data-testid="signin-starting"');
  });
  it("waiting for the browser: says so and offers the link with Open and Copy", () => {
    const html = render({ kind: "waiting", method: "browser", url: "https://example.test/login", command: "codex login" });
    expect(html).toContain("Waiting for you to finish signing in…");
    expect(html).toContain("Open sign-in page");
    expect(html).toContain("Copy link");
  });
  it("waiting without a link shows no link buttons", () => {
    expect(render({ kind: "waiting", method: "browser", url: null, command: null })).not.toContain("Copy link");
  });
  it("waiting in Terminal: points at the Terminal window", () => {
    expect(render({ kind: "waiting", method: "terminal", url: null, command: "agy" })).toContain("Terminal window that opened");
  });
  it("failed: a plain reason, Try again, and the Terminal fallback with the exact command", () => {
    const html = render({ kind: "failed", reason: "agy could not start.", timedOut: false, command: "agy" });
    expect(html).toContain("Couldn’t sign in to Antigravity. agy could not start.");
    expect(html).toContain("Try again");
    expect(html).toContain("Open Terminal and run: agy");
    expect(html).toContain('role="alert"');
  });
  it("timed out: names the 3 minutes; no Terminal button when this page cannot open one", () => {
    const html = render({ kind: "failed", reason: "", timedOut: true, command: "codex login" }, false);
    expect(html).toContain("wasn’t finished within 3 minutes");
    expect(html).not.toContain("Open Terminal and run");
  });
});

describe("withLocalConnect", () => {
  const base = { connect: async () => ({ method: "browser" as const }), list: async () => [] } as unknown as AgentsApi;
  it("starts the login on this computer and returns what it answered", async () => {
    const calls: unknown[] = [];
    const api = withLocalConnect(base, async (name, args) => { calls.push([name, args]); return { started: true, method: "terminal", command: "agy" }; });
    expect(await api.connect("antigravity")).toMatchObject({ method: "terminal", command: "agy" });
    await api.openTerminal!("antigravity");
    expect(calls).toEqual([["coder.connect", { agent: "antigravity" }], ["coder.open_terminal", { agent: "antigravity" }]]);
  });
  it("falls back to control's queue only when the node does not know the op", async () => {
    const old = withLocalConnect(base, async () => { throw new Error("unknown op coder.connect"); });
    expect(await old.connect("codex")).toMatchObject({ method: "browser" });
    const refused = withLocalConnect(base, async () => { throw new Error("codex is not installed on this computer."); });
    await expect(refused.connect("codex")).rejects.toThrow("not installed");
  });
});
