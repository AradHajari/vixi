import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "../i18n/provider";
import { WakeRow } from "./wake-status";

const messages = { app: { nav: { gate: { wakingInline: "Waking Vixi… you can start typing", wakingTitle: "Waking Vixi" } } } };
const row = (running: boolean, reserve: boolean) => renderToStaticMarkup(createElement(I18nProvider, {
  locale: "en", messages, children: createElement(WakeRow, { running, queue: null, wakeError: null, retryWake: () => undefined, typing: true, reserve }),
}));
const height = (html: string) => /class="[^"]*\b(h-8)\b[^"]*"/.exec(html)?.[1];

describe("WakeStatus above the composer", () => {
  it("keeps the same height when Vixi starts running on a new chat, so the composer does not jump", () => {
    const waking = row(false, true), running = row(true, true);
    expect(waking).toContain('data-testid="waking-inline"');
    expect(running).toContain('data-testid="waking-space"');
    expect(running).toContain('aria-hidden="true"');
    expect(height(running)).toBe(height(waking));
    expect(height(waking)).toBe("h-8");
  });
  it("takes no room once running where the composer is pinned to the bottom", () => {
    expect(row(true, false)).toBe("");
  });
});
