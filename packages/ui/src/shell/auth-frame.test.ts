import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "../components/i18n/provider";
import { AuthFrame } from "./shell";

const messages = { brand: { tagline: "Your computer. Done." }, auth: { layout: { body: "Sign in to continue." } } };
const html = renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages, children: createElement(AuthFrame, null, createElement("form", { id: "f" }, "form")) }));

describe("AuthFrame", () => {
  it("renders the form on the canvas with the brand line under it, in one column at every width", () => {
    expect(html).toContain("bg-canvas");
    expect(html).not.toContain("grid-cols");
    // The brand line follows the form inside <main>; decorative, so out of the a11y tree.
    expect(html).toMatch(/<main id="main"[^>]*>.*<form id="f">form<\/form><aside aria-hidden="true" class="au-panel"/);
  });
  it("shows the brand line at every width (the card and the line share one column)", () => {
    const css = readFileSync(new URL("../components/auth.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.au-card \{[^}]*border-radius: var\(--r-2xl\)[^}]*box-shadow: var\(--e-1\)/);
    expect(css).not.toMatch(/\.au-panel \{[^}]*display: none/);
  });
  it("passes the localized tagline and body to the brand line", () => {
    expect(html).toContain("Your computer. Done.");
    expect(html).toContain("Sign in to continue.");
  });
});
