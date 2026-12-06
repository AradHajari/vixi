import { describe, expect, it, vi } from "vitest";
import { armBack, handleBack, pushBack } from "./back-stack";

/** useBackClose's effect as React runs it: when the deps change, the old cleanup runs, then the effect again. */
function effect(close: () => void, withKey: boolean) {
  let deps: unknown[] | null = null;
  let cleanup: (() => void) | undefined;
  return (open: boolean, key: unknown) => {
    const next = withKey ? [open, key] : [open];
    if (deps && deps.length === next.length && deps.every((d, i) => Object.is(d, next[i]))) return;
    cleanup?.();
    cleanup = armBack(open, close);
    deps = next;
  };
}

describe("back stack", () => {
  it("is false when nothing is open", () => {
    expect(handleBack()).toBe(false);
  });

  it("closes only the top layer, last in first out", () => {
    const a = vi.fn(), b = vi.fn();
    pushBack(a); pushBack(b);
    expect(handleBack()).toBe(true);
    expect(b).toHaveBeenCalledTimes(1);
    expect(a).not.toHaveBeenCalled();
    expect(handleBack()).toBe(true);
    expect(a).toHaveBeenCalledTimes(1);
    expect(handleBack()).toBe(false);
  });

  it("the remover is idempotent and only removes its own layer", () => {
    const a = vi.fn(), b = vi.fn();
    pushBack(a);
    const offB = pushBack(b);
    offB(); offB();
    expect(handleBack()).toBe(true);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    expect(handleBack()).toBe(false);
  });

  it("a layer removed after Back closed it does not remove another", () => {
    const a = vi.fn(), b = vi.fn();
    pushBack(a);
    const offB = pushBack(b);
    handleBack(); // closes b; its effect cleanup then calls offB
    offB();
    expect(handleBack()).toBe(true);
    expect(a).toHaveBeenCalledTimes(1);
  });

  it("a layer that stays open while its content changes gets one Back entry per thing it shows", () => {
    // A depth-2 helper's chat: Back goes up to its parent (the layer stays open), Back again closes to the main chat.
    let shown = "run:child";
    const parentOf: Record<string, string> = { "run:child": "run:parent", "run:parent": "root" };
    const render = effect(() => { shown = parentOf[shown]!; }, true);
    render(true, shown);
    expect(handleBack()).toBe(true);
    expect(shown).toBe("run:parent");
    render(shown !== "root", shown);
    expect(handleBack()).toBe(true);
    expect(shown).toBe("root");
    render(shown !== "root", shown);
    expect(handleBack()).toBe(false);
  });

  it("without the key the second Back finds nothing (the bug: the app closed)", () => {
    let shown = "run:child";
    const parentOf: Record<string, string> = { "run:child": "run:parent", "run:parent": "root" };
    const render = effect(() => { shown = parentOf[shown]!; }, false);
    render(true, shown);
    expect(handleBack()).toBe(true);
    render(shown !== "root", shown);
    expect(handleBack()).toBe(false);
    render(false, "root");
  });
});
