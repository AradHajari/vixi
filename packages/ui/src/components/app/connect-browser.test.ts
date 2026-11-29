import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/provider";
import messages from "../../../../../apps/app-assets/messages/app/en.json";

vi.mock("./app-root", () => ({ useApp: () => ({ billing: { plan: "free", trialEligible: true }, client: {}, toast: () => {} }) }));

const { ConnectFailure } = await import("./connect-browser");

const render = (upgrade?: boolean) => renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages, children: createElement(ConnectFailure, { message: "Your plan allows one computer.", upgrade, onRetry: () => {} }) }));

describe("ConnectFailure", () => {
  it("shows the Upgrade prompt, not a Retry, on upgrade_required", () => {
    const html = render(true);
    expect(html).toContain("upgrade-multipleComputers");
    expect(html).toContain("Your plan allows one computer.");
    expect(html).not.toMatch(/retry/i);
  });
  it("keeps the error box with Retry for other failures", () => {
    const html = render(false);
    expect(html).not.toContain("upgrade-multipleComputers");
    expect(html).toMatch(/retry|try again/i);
  });
});
