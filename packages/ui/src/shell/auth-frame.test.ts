import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "../components/i18n/provider";
import { AuthFrame } from "./shell";

const messages = { brand: { tagline: "Your computer. Done." }, auth: { layout: { body: "Sign in to continue." } } };
const html = renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages, children: createElement(AuthFrame, null, createElement("form", { id: "f" }, "form")) }));

describe("AuthFrame", () => {
  it("renders the form beside the mascot brand panel in a two-column grid on wide windows", () => {
    expect(html).toContain("lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]");
    expect(html).toMatch(/<main id="main"[^>]*>.*<form id="f">form<\/form><\/main>/);
    // Hidden below 1024 px, shown beside the form above it (auth.css .au-panel); decorative, so out of the a11y tree.
    expect(html).toMatch(/<aside aria-hidden="true" class="au-panel"/);
  });
  it("shows the brand panel only on wide windows", () => {
    const css = readFileSync(new URL("../components/auth.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.au-panel \{[^}]*display: none/);
    expect(css).toMatch(/@media \(min-width: 1024px\) \{ \.au-panel \{ display: block; \} \}/);
  });
  it("passes the localized tagline (split per sentence) and body to the panel", () => {
    expect(html).toContain("Your computer.");
    expect(html).toContain("Done.");
    expect(html).toContain("Sign in to continue.");
    expect(html).toContain("<img");   // the mascot
  });
});
