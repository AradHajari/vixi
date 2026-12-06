import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "../components/i18n/provider";
import { ThemeToggle } from "../components/ui";

const messages = { common: { theme: { toDark: "Switch to dark mode", toLight: "Switch to light mode" } } };

describe("ThemeToggle outside the app stylesheet", () => {
  // The public site's frozen stylesheet has no .icon-btn/.theme-toggle rules, only Tailwind utilities scanned from
  // @vixi/ui: the toggle must size itself and stack its icons with utilities, or it renders 0x0 there.
  it("carries its own size, layout and hidden-icon utilities", () => {
    const html = renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages, children: createElement(ThemeToggle) }));
    const cls = /class="([^"]+)"/.exec(html)![1]!.split(" ");
    for (const c of ["inline-grid", "size-9", "place-items-center", "*:size-[18px]", "*:[grid-area:1/1]", "*:data-[on=false]:opacity-0"]) expect(cls).toContain(c);
    expect(html).toContain('aria-label="Switch to dark mode"');
  });
});
