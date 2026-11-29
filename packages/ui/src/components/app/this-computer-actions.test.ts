import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/provider";
import messages from "../../../../../apps/app-assets/messages/app/en.json";
import { ThisComputerActions } from "./computers";

const host = { connectThisComputer: vi.fn(async () => {}), showPairCode: vi.fn(), removeThisComputer: vi.fn(async () => null) };
const render = (props: { paired: boolean; confirming: boolean }) => renderToStaticMarkup(createElement(I18nProvider, {
  locale: "en", messages,
  children: createElement(ThisComputerActions, { host, ...props, onConnect: vi.fn(), onSignOut: vi.fn(), onCancel: vi.fn(), onConfirm: vi.fn() }),
}));

describe("this computer's actions in Devices (#43)", () => {
  it("an already-paired computer gets no Connect button", () => {
    expect(render({ paired: false, confirming: false })).toContain("Connect this computer");
    const html = render({ paired: true, confirming: false });
    expect(html).not.toContain("Connect this computer");
    expect(html).toContain('data-testid="sign-out-this-computer"');
  });
  it("Sign out asks first: the confirm dialog shows only once asked, and nothing is revoked by rendering it", () => {
    expect(render({ paired: true, confirming: false })).not.toContain("Sign out of this device?");
    const html = render({ paired: true, confirming: true });
    expect(html).toContain("Sign out of this device?");
    expect(html).toContain('data-testid="sign-out-this-computer-confirm"');
    expect(html).toContain("Cancel");
    expect(host.removeThisComputer).not.toHaveBeenCalled();
  });
});
