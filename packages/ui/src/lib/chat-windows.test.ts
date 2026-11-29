import { describe, expect, it, vi } from "vitest";
import { reportWindowChat, rowClickIntent, windowKey } from "./chat-windows";
import { whileLeader } from "./leader";

describe("chat windows", () => {
  it("a plain click opens here; Cmd/Ctrl/Option-click opens a window; never without window support", () => {
    expect(rowClickIntent({}, true)).toBe("here");
    expect(rowClickIntent({ metaKey: true }, true)).toBe("window");
    expect(rowClickIntent({ ctrlKey: true }, true)).toBe("window");
    expect(rowClickIntent({ altKey: true }, true)).toBe("window");
    expect(rowClickIntent({ shiftKey: true, metaKey: true }, true)).toBe("here"); // Shift-click stays a selection gesture
    expect(rowClickIntent({ metaKey: true }, false)).toBe("here"); // the web
  });
  it("a helper window is keyed by chat and helper", () => {
    expect(windowKey("c1")).toBe("c1");
    expect(windowKey("c1", "r:m")).toBe("c1|r:m");
  });
  it("reports the chat to the shell and calls back when another window already has it", async () => {
    const setChat = vi.fn(async (c: string | null) => (c === "taken" ? "main" : null));
    const host = { windows: { setChat } } as never;
    const onConflict = vi.fn();
    reportWindowChat(host, "c1", null, "Hello", onConflict);
    reportWindowChat(host, "taken", null, "X", onConflict);
    await new Promise((r) => setTimeout(r, 0));
    expect(setChat).toHaveBeenCalledWith("c1", null, "Hello");
    expect(onConflict).toHaveBeenCalledTimes(1);
    reportWindowChat({} as never, "c1", null, null, onConflict); // the web: nothing happens
  });
});

describe("leader election", () => {
  const fakeLocks = () => {
    const held = new Map<string, Promise<unknown>>();
    return { request: (name: string, opts: { signal?: AbortSignal }, cb: () => Promise<void>) => {
      const prev = held.get(name) ?? Promise.resolve();
      const run = prev.then(() => (opts.signal?.aborted ? undefined : cb()));
      held.set(name, run.catch(() => undefined));
      return run;
    } };
  };
  it("only one window runs the work; when it stops the next takes over", async () => {
    vi.stubGlobal("navigator", { locks: fakeLocks() });
    const running: string[] = [];
    const mk = (id: string) => whileLeader("x", (signal) => new Promise<void>((r) => { running.push(id); signal.addEventListener("abort", () => r()); }));
    const stopA = mk("A"); const stopB = mk("B"); const stopC = mk("C");
    await new Promise((r) => setTimeout(r, 10));
    expect(running).toEqual(["A"]);
    stopA();
    await new Promise((r) => setTimeout(r, 10));
    expect(running).toEqual(["A", "B"]);
    stopB(); stopC();
    await new Promise((r) => setTimeout(r, 10));
    expect(running).toEqual(["A", "B"]); // C was stopped before its turn
    vi.unstubAllGlobals();
  });
  it("without Web Locks every window works for itself", async () => {
    vi.stubGlobal("navigator", {});
    let n = 0;
    const s = whileLeader("y", async () => { n++; });
    whileLeader("y", async () => { n++; });
    await new Promise((r) => setTimeout(r, 0));
    expect(n).toBe(2);
    s();
    vi.unstubAllGlobals();
  });
});
