// @vitest-environment happy-dom
// The AI cursor in the two page scripts (Chrome extension overlay.ts, Safari / Vixi's own Chrome vixi_overlay.js) must behave
// identically: the same messages in the same order give the same cursor state (rest corner, glide, ripple, return, fade, labels).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

type Api = { apply: (m: Record<string, unknown>) => { ms?: number } | void };
const shadows: ShadowRoot[] = [];
let ts: { api: Api; root: ShadowRoot };
let js: { api: Api; root: ShadowRoot };

beforeAll(async () => {
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init: ShadowRootInit) {
    const r = attach.call(this, { ...init, mode: "open" });
    shadows.push(r);
    return r;
  };
  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: { onMessage: { addListener: () => undefined }, sendMessage: () => Promise.resolve(null) },
    i18n: { getUILanguage: () => "en-US" },
  };
  Object.defineProperty(window, "innerWidth", { value: 1000, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 700, configurable: true });
  await import("../src/page/overlay");
  ts = { api: (globalThis as unknown as { __vixiOverlay: Api }).__vixiOverlay, root: shadows[0]! };
  const src = readFileSync(resolve(process.cwd(), "../../python/hermes_node/src/hermes_node/tools/vixi_overlay.js"), "utf8");
  delete (globalThis as unknown as { __vixiOverlay?: Api }).__vixiOverlay; // the Chrome one is captured; the Safari script installs only over nothing
  (0, eval)(src);
  js = { api: (globalThis as unknown as { __vixiOverlay: Api }).__vixiOverlay, root: shadows[1]! };
});
afterEach(() => vi.useRealTimers());

const snap = (root: ShadowRoot) => {
  const c = root.querySelector(".cur") as HTMLElement;
  return {
    on: c.classList.contains("on"), click: c.classList.contains("click"), rest: c.hasAttribute("data-rest"), at: c.style.transform,
    text: root.querySelector(".cur-text")!.textContent, action: c.getAttribute("data-action"), dir: c.getAttribute("data-dir"), btn: c.getAttribute("data-btn"),
  };
};

type Step = ["msg", Record<string, unknown>] | ["wait", number];
const SCENARIOS: Record<string, Step[]> = {
  "reading then click then back to rest": [
    ["msg", { op: "set", state: "active" }], ["msg", { op: "cursor", action: "move", labelKey: "reading" }], ["wait", 800],
    ["msg", { op: "cursor", action: "click", x: 300, y: 200, labelKey: "click", labelArg: "Sign in" }], ["wait", 300], ["wait", 200], ["wait", 700], ["wait", 4000],
  ],
  "typing, scrolling and keys never move it": [
    ["msg", { op: "set", state: "active" }], ["msg", { op: "cursor", action: "type", x: 10, y: 10, labelKey: "type", labelArg: "Email" }], ["wait", 100],
    ["msg", { op: "cursor", action: "scroll", dir: "down", labelKey: "scrollDown" }], ["wait", 100], ["msg", { op: "cursor", action: "move", labelKey: "press", labelArg: "Enter" }], ["wait", 3500],
  ],
  "double click, right click, hover, drag": [
    ["msg", { op: "set", state: "active" }],
    ["msg", { op: "cursor", action: "dblclick", x: 400, y: 300, labelKey: "dblclick", labelArg: "Row" }], ["wait", 500], ["wait", 200], ["wait", 800],
    ["msg", { op: "cursor", action: "rightclick", x: 500, y: 100, labelKey: "rightclickAny" }], ["wait", 600], ["wait", 800],
    ["msg", { op: "cursor", action: "hover", x: 500, y: 100, labelKey: "hover", labelArg: "Menu" }], ["wait", 900],
    ["msg", { op: "cursor", action: "drag", x: 100, y: 100, to: { x: 700, y: 400 }, labelKey: "drag", labelArg: "Card" }], ["wait", 600], ["wait", 600], ["wait", 1500],
  ],
  "still working after 4 s, waiting never": [
    ["msg", { op: "set", state: "active" }], ["msg", { op: "cursor", action: "move", labelKey: "reading" }], ["wait", 1500],
    ["msg", { op: "cursor", action: "move", labelKey: "reading" }], ["wait", 1500], ["msg", { op: "cursor", action: "move", labelKey: "reading" }], ["wait", 1500],
    ["msg", { op: "cursor", action: "move", labelKey: "reading" }], ["msg", { op: "cursor", action: "move", labelKey: "waiting" }], ["wait", 1500],
    ["msg", { op: "cursor", action: "move", labelKey: "waiting" }], ["wait", 1500], ["msg", { op: "cursor", action: "move", labelKey: "waiting" }], ["wait", 1500],
    ["msg", { op: "cursor", action: "move", labelKey: "waiting" }], ["wait", 1500],
  ],
  "hide, takeover, interrupted return": [
    ["msg", { op: "set", state: "active" }], ["msg", { op: "cursor", action: "click", x: 200, y: 200, labelKey: "clickAny" }], ["wait", 700],
    ["msg", { op: "cursor", action: "move", labelKey: "viewing" }], ["wait", 1500], ["msg", { op: "cursor-hide" }],
    ["msg", { op: "cursor", action: "move", labelKey: "searching" }], ["msg", { op: "set", state: "takeover", user: true }],
    ["msg", { op: "cursor", action: "move", labelKey: "reading" }], ["msg", { op: "set", state: "active", user: true }], ["msg", { op: "cursor", action: "move", labelKey: "reading" }],
  ],
};

describe("overlay.ts and vixi_overlay.js behave the same", () => {
  for (const [name, steps] of Object.entries(SCENARIOS)) {
    it(name, () => {
      const run = (o: { api: Api; root: ShadowRoot }) => {
        vi.useFakeTimers();
        o.api.apply({ op: "remove" });
        const out: unknown[] = [];
        for (const [kind, v] of steps) {
          if (kind === "wait") { vi.advanceTimersByTime(v); out.push(["t", v, snap(o.root)]); }
          else { const r = o.api.apply(v); out.push(["m", v.labelKey ?? v.op, r ?? null, snap(o.root)]); }
        }
        vi.useRealTimers();
        return out;
      };
      const a = run(ts);
      const b = run(js);
      expect(b).toEqual(a);
      // and the run is not trivially empty: the cursor did show up at some point
      expect(a.some((s) => (s as [string, ...unknown[]]).slice(-1).some((x) => (x as { on?: boolean }).on))).toBe(true);
    });
  }
});
