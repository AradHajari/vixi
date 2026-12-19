import { expect, it } from "@effect/vitest";

import { toExtensionBatch, toExtensionCall } from "./extension.ts";

it.each([
  [
    "click by aria ref",
    "click",
    { locator: "aria-ref=e12", tabId: "4", button: "left" },
    { tool: "browser.click", args: { ref: "e12", tab: "4", button: "left" } },
  ],
  [
    "scroll deltas",
    "scroll",
    { deltaY: 300, locator: "#list" },
    { tool: "browser.scroll", args: { dy: 300, selector: "#list" } },
  ],
  [
    "drag source onto target",
    "drag",
    { source: "aria-ref=a", target: "aria-ref=b" },
    { tool: "browser.drag", args: { from: { ref: "a" }, to: { ref: "b" } } },
  ],
  [
    "dialog dismiss",
    "dialog",
    { accept: false },
    { tool: "browser.dialog", args: { action: "dismiss" } },
  ],
  [
    "wait for url",
    "waitFor",
    { urlIncludes: "/done", timeoutMs: 5000 },
    { tool: "browser.wait", args: { url_contains: "/done", timeout_ms: 5000 } },
  ],
  [
    "snapshot keeps interactiveOnly",
    "snapshot",
    { interactiveOnly: true },
    { tool: "browser.snapshot", args: { interactiveOnly: true } },
  ],
  [
    "dev-server targets stay in the built-in browser",
    "navigate",
    { target: { kind: "environment-port", port: 3000 } },
    { unsupported: expect.stringContaining("url") },
  ],
] as const)("maps %s", (_name, operation, input, expected) => {
  expect(toExtensionCall(operation, input)).toEqual(expected);
});

it("maps the resolved extension tab over the preview tab id, and batch steps' locators", () => {
  expect(toExtensionCall("type", { tabId: "mail", text: "hi" }, 9)).toEqual({
    tool: "browser.type",
    args: { text: "hi", tab: "9" },
  });
  expect(
    toExtensionBatch({
      steps: [
        { tool: "click", args: { locator: "aria-ref=e1" } },
        { tool: "draw", args: { points: [{ x: 1, y: 2 }] } },
        { tool: "drag", args: { source: "aria-ref=e2", target: "#bin" } },
        { tool: "wait", args: { urlIncludes: "/done", timeoutMs: 5000 } },
      ],
      snapshot: true,
    }),
  ).toEqual({
    args: {
      steps: [
        { tool: "browser.click", args: { ref: "e1" } },
        { tool: "draw", args: { points: [{ x: 1, y: 2 }] } },
        { tool: "browser.drag", args: { from: { ref: "e2" }, to: { selector: "#bin" } } },
        { tool: "browser.wait", args: { url_contains: "/done", timeout_ms: 5000 } },
      ],
      snapshot: true,
    },
  });
  expect(toExtensionBatch({ steps: [{ tool: "navigate", args: { target: 3000 } }] })).toEqual({
    unsupported: expect.stringContaining("Step 1:"),
  });
});
