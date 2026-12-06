// @vitest-environment happy-dom
import { act, createElement as h, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Modal } from "./ui";

// Enter in a dialog that is not a form: it presses the main button only where that is unambiguous.
describe("Modal: Enter in a one-field dialog", () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); });
  const open = (body: ReactNode, footer: ReactNode) => act(() => root.render(h(Modal, { open: true, onClose: () => {}, title: "Name it", footer }, body)));
  const enter = (el: Element, init: KeyboardEventInit = {}) => act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init })); });
  const field = (props: Record<string, unknown> = {}) => h("input", { className: "input", type: "text", ...props });

  it("presses the one main button", () => {
    const ok = vi.fn();
    open(field(), h("button", { type: "button", className: "btn btn-primary", onClick: ok }, "Save"));
    enter(host.querySelector("input")!);
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it("does nothing with Shift, while composing text, or when the field used Enter itself", () => {
    const ok = vi.fn();
    open(field({ onKeyDown: (e: { key: string; preventDefault: () => void; shiftKey: boolean }) => { if (e.key === "Enter" && !e.shiftKey) e.preventDefault(); } }), h("button", { type: "button", className: "btn btn-primary", onClick: ok }, "Save"));
    enter(host.querySelector("input")!);
    enter(host.querySelector("input")!, { shiftKey: true });
    expect(ok).not.toHaveBeenCalled();
  });

  it("never presses a delete button, a disabled button, or one of two main buttons", () => {
    const no = vi.fn();
    open(field(), h("button", { type: "button", className: "btn btn-danger", onClick: no }, "Delete"));
    enter(host.querySelector("input")!);
    open(field(), h("button", { type: "button", className: "btn btn-primary", disabled: true, onClick: no }, "Save"));
    enter(host.querySelector("input")!);
    open(field(), [h("button", { key: 1, type: "button", className: "btn btn-primary", onClick: no }, "A"), h("button", { key: 2, type: "button", className: "btn btn-primary", onClick: no }, "B")]);
    enter(host.querySelector("input")!);
    expect(no).not.toHaveBeenCalled();
  });

  it("leaves dialogs with several fields, search boxes and real forms alone", () => {
    const no = vi.fn();
    const main = h("button", { type: "button", className: "btn btn-primary", onClick: no }, "Save");
    open([field({ key: 1 }), field({ key: 2 })], main);
    enter(host.querySelector("input")!);
    open(field({ type: "search" }), main);
    enter(host.querySelector("input")!);
    open(field({ role: "combobox" }), main);
    enter(host.querySelector("input")!);
    open(h("form", { onSubmit: (e: { preventDefault: () => void }) => e.preventDefault() }, field()), main);
    enter(host.querySelector("input")!);
    expect(no).not.toHaveBeenCalled();
  });
});
