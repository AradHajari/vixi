// QA-007: the wake starts at sign-in (app-root's instance gate), but the first-run welcome hid the composer and with it
// the only wake status, so the owner saw "waking" only after Skip. The welcome must show the wake under way itself.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { InstanceState } from "@hermes/client";
import { I18nProvider } from "../i18n/provider";
import messages from "../../../../../apps/app-assets/messages/app/en.json";

const app = vi.hoisted(() => ({ instance: { status: "asleep" } as Partial<InstanceState>, wakeError: null as string | null }));
vi.mock("./app-root", () => ({ useApp: () => ({ client: {}, instance: app.instance, wakeError: app.wakeError, retryWake: async () => {} }) }));
vi.mock("../../lib/connections", () => ({ useConnections: () => ({ list: [] }) }));
vi.mock("./connect-flow", () => ({ ConnIcon: () => null, useConnectFlow: () => ({ dialogs: null, oauth: null, busy: null, connect: async () => {} }) }));

const { FirstRun } = await import("./onboarding");
const { WakeStatus } = await import("./wake-status");

const wrap = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages, children: child }));
const welcome = (o: { instance: Partial<InstanceState>; wakeError?: string | null; modal?: boolean }) => {
  app.instance = o.instance;
  app.wakeError = o.wakeError ?? null;
  return wrap(createElement(FirstRun, { initial: [], onFinish: () => {}, modal: o.modal }));
};

describe("first-run welcome shows the wake (QA-007)", () => {
  it("says Vixi is waking while the instance sleeps or wakes, before any Skip", () => {
    for (const status of ["asleep", "waking", "draining"] as const) {
      const html = welcome({ instance: { status } });
      expect(html).toContain('data-testid="waking-inline"');
      expect(html).toContain("Waking Vixi…");
      // The composer is hidden behind the welcome: no "you can start typing" here.
      expect(html).not.toContain("you can start typing");
    }
  });
  it("shows nothing once Vixi runs", () => {
    const html = welcome({ instance: { status: "running" } });
    expect(html).not.toContain('data-testid="waking-inline"');
    expect(html).not.toContain('data-testid="wake-error"');
  });
  it("shows a failed wake with Try now", () => {
    const html = welcome({ instance: { status: "asleep" }, wakeError: "Network down" });
    expect(html).toContain('data-testid="wake-error"');
    // Inside the welcome, above its buttons; at phone width the welcome's wrapper (.ct-onb-wrap, chat.css) brings the 16 px gutter.
    expect(html).toMatch(/data-testid="first-run"[^]*data-testid="wake-error"[^]*class="ct-onb-foot"/);
    expect(html).toContain("Network down");
    expect(html).toContain("Try now");
  });
  it("shows the place in line at capacity", () => {
    const html = welcome({ instance: { status: "asleep", queue: { position: 3, etaSec: null } as InstanceState["queue"] } });
    expect(html).toContain('data-testid="waking-inline"');
    expect(html).toContain("2 ahead of you");
  });
  it("never in the Settings sheet (Vixi is already up there, and it is not the first screen)", () => {
    const html = welcome({ instance: { status: "asleep" }, modal: true });
    expect(html).not.toContain('data-testid="waking-inline"');
  });
});

describe("WakeStatus above the composer", () => {
  it("tells the user they can type while Vixi wakes", () => {
    app.instance = { status: "asleep" };
    app.wakeError = null;
    expect(wrap(createElement(WakeStatus, { typing: true }))).toContain("you can start typing");
  });
});
