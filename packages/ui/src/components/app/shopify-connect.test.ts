import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Connection } from "@hermes/client";
import { I18nProvider } from "../i18n/provider";
import messages from "../../../../../apps/app-assets/messages/app/en.json";

vi.mock("./app-root", () => ({ useApp: () => ({ client: { shopify: {} }, toast: () => {} }) }));

const { ShopifyConnectDialog } = await import("./shopify-connect");

const card = (over: Partial<Connection> = {}) => ({ id: "shopify", name: "Shopify", icon: "shopify", kind: "shop_install", state: "not_connected", unlocks: [], configured: true, ...over }) as unknown as Connection;

function render(oauthConfigured: boolean, c = card()) {
  return renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages, children: createElement(ShopifyConnectDialog, {
    c, oauthConfigured, onClose: () => {}, onInstall: () => {}, onConnected: () => {},
  }) }));
}

describe("ShopifyConnectDialog", () => {
  it("leads with one-tap install when the Shopify app is configured", () => {
    const html = render(true);
    expect(html).toContain("Connect Shopify");
    expect(html).toContain('data-testid="shopify-continue"');
    expect(html).toContain("Use an Admin API token instead");
    expect(html).not.toContain('id="shopify-token"');
  });
  it("goes straight to the token path when it isn't", () => {
    const html = render(false);
    expect(html).toContain('id="shopify-token"');
    expect(html).toContain("create an app for your store");
    expect(html).toContain("Open app settings in Shopify");
    expect(html).toContain("Stored in your encrypted vault");
    expect(html).not.toContain('data-testid="shopify-continue"');
    expect(html).not.toContain("Back to one-tap connect");
  });
  it("prefills the store when reconnecting", () => {
    const html = render(false, card({ account: "acme.myshopify.com", state: "needs_attention" }));
    expect(html).toContain('value="acme.myshopify.com"');
    expect(html).toContain("Will connect acme.myshopify.com");
  });
});
