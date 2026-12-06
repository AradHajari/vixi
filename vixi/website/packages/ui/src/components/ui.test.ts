// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Modal } from "./ui";

describe("Modal ResizeObserver stability (FE-001)", () => {
  let host: HTMLDivElement;
  let constructed = 0;
  let disconnected = 0;
  let origRO: typeof globalThis.ResizeObserver;
  let origShowModal: typeof HTMLDialogElement.prototype.showModal | undefined;
  let origClose: typeof HTMLDialogElement.prototype.close | undefined;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    constructed = 0;
    disconnected = 0;
    origRO = globalThis.ResizeObserver;
    class FakeRO {
      constructor(_cb: ResizeObserverCallback) { constructed++; }
      observe() { /* noop */ }
      unobserve() { /* noop */ }
      disconnect() { disconnected++; }
    }
    globalThis.ResizeObserver = FakeRO as unknown as typeof ResizeObserver;
    origShowModal = HTMLDialogElement.prototype.showModal;
    origClose = HTMLDialogElement.prototype.close;
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute("open"); };
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    globalThis.ResizeObserver = origRO;
    if (origShowModal) HTMLDialogElement.prototype.showModal = origShowModal;
    if (origClose) HTMLDialogElement.prototype.close = origClose;
    host.remove();
  });

  it("constructs ResizeObserver once while open across child re-renders and disconnects on close", async () => {
    let bump!: () => void;
    let close!: () => void;
    function Harness() {
      const [open, setOpen] = useState(true);
      const [count, setCount] = useState(0);
      bump = () => setCount((c) => c + 1);
      close = () => setOpen(false);
      return createElement(
        Modal,
        { open, onClose: () => setOpen(false), title: "Title" },
        createElement("div", null, `Count: ${count}`),
      );
    }

    const root = createRoot(host);
    await act(async () => { root.render(createElement(Harness)); });
    expect(constructed).toBe(1);
    expect(disconnected).toBe(0);

    for (let i = 0; i < 5; i++) {
      await act(async () => { bump(); });
    }
    expect(constructed).toBe(1);
    expect(disconnected).toBe(0);

    await act(async () => { close(); });
    expect(disconnected).toBe(1);
    await act(async () => { root.unmount(); });
    vi.restoreAllMocks();
  });
});
