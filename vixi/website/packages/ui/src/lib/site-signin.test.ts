import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIGNIN_EVENT, SIGNIN_TTL_MS, startSignIn, takeSignIn } from "./site-signin";

/** The tests run in node: a window with a sessionStorage and an event target. */
function stubWindow() {
  const mem = new Map<string, string>();
  const target = new EventTarget();
  vi.stubGlobal("window", {
    sessionStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) },
    addEventListener: target.addEventListener.bind(target), dispatchEvent: target.dispatchEvent.bind(target),
  });
}

describe("site sign-in handoff (QA-160)", () => {
  beforeEach(stubWindow);
  it("stores the request, tells a mounted chat, and is taken once", () => {
    const seen = vi.fn();
    window.addEventListener(SIGNIN_EVENT, (e) => seen((e as CustomEvent).detail));
    startSignIn({ site: "auth.uber.com", provider: "google" }, 1000);
    expect(seen).toHaveBeenCalledWith({ site: "auth.uber.com", provider: "google", at: 1000 });
    expect(takeSignIn(1500)).toMatchObject({ site: "auth.uber.com", provider: "google" });
    expect(takeSignIn(1500)).toBeNull();
  });
  it("forgets a stale request and survives junk", () => {
    startSignIn({ site: "x.com", provider: "apple", ask: "open it" }, 0);
    expect(takeSignIn(SIGNIN_TTL_MS + 1)).toBeNull();
    window.sessionStorage.setItem("vixi:site-signin", "{nope");
    expect(takeSignIn()).toBeNull();
  });
});
