import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { setEdition } from "../../lib/edition";
import { I18nProvider, useT } from "./provider";

const messages = { app: { chat: { devices: { cloud: "Vixi cloud", more: "+{count}" }, origin: { cloud: "Vixi cloud" } }, selfHosted: { server: { label: "Server" } } } };
const Show = ({ ns }: { ns: string }) => { const t = useT(ns); return createElement("span", null, `${t("cloud")}|${ns === "app.chat.devices" ? t("more", { count: 2 }) : ""}`); };
const render = (ns: string) => renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages, children: createElement(Show, { ns }) }));

afterEach(() => setEdition(null));

describe("useT on a self-hosted server", () => {
  it("names the server where a chat runs instead of Vixi cloud; everything else is unchanged", () => {
    expect(render("app.chat.devices")).toBe("<span>Vixi cloud|+2</span>");
    setEdition({ edition: "self-hosted" });
    expect(render("app.chat.devices")).toBe("<span>Server|+2</span>");
    expect(render("app.chat.origin")).toBe("<span>Server|</span>");
  });
});
