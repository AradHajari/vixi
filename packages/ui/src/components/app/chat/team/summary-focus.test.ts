// The phone summary row's focus ring (prod check on 6d83105, Pixel 7): after Escape closed the tree sheet, focus came back
// to the row with the global ring (2 px outside the row), and the dock's opening clip cut its bottom edge off.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ROOT_KEY, buildTree } from "@hermes/client";
import { I18nProvider } from "../../../i18n/provider";
import type { Messages } from "../../../../lib/i18n/format";
import en from "../../../../../../../apps/app-assets/messages/app/en.json";
import { foldScene, teamScene } from "./fixtures";
import { TeamSummary } from "./team-summary";

const css = readFileSync(new URL("./team.css", import.meta.url), "utf8");
const rule = (sel: string) => new RegExp(`(^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[2] ?? "";
const px = (decl: string, prop: string) => Number(new RegExp(`${prop}: (-?\\d+)px`).exec(decl)?.[1]);

describe("phone summary row: a focus ring the dock's clip cannot cut", () => {
  it("the row sits flush inside the dock's opening clip (.vx-collapse > div clips its overflow)", () => {
    const { swarm } = foldScene(teamScene("running"));
    const tree = buildTree(swarm, { status: "running", activity: null });
    const html = renderToStaticMarkup(createElement(I18nProvider, {
      locale: "en", messages: en as unknown as Messages,
      children: createElement(TeamSummary, { tree, current: ROOT_KEY, onOpen: () => {} }),
    }));
    expect(html).toMatch(/^<div class="tm tm-dock vx-collapse"[^>]*><div><div class="tm-dock-in"><button type="button" class="tm-summary"/);
  });
  it("draws its keyboard ring inside its own box (inset at least the ring's width), only for :focus-visible", () => {
    const ring = rule(".tm-summary:focus-visible");
    expect(ring).toMatch(/outline: 2px solid var\(--accent\)/);
    expect(px(ring, "outline-offset")).toBeLessThanOrEqual(-2);
    expect(css).not.toMatch(/\.tm-summary:focus(?!-visible)/);   // a tap (no keyboard) never shows it
  });
});
