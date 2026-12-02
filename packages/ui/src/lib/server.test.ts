import { beforeEach, describe, expect, it, vi } from "vitest";
import { isSelfHosted, serverSendsMail, setEdition } from "./edition";
import { captureSetupToken, clearSetupToken, parseSetupToken, setupToken } from "./setup-token";
import { chooseServer, switchAccountStorage } from "./server-switch";

const A = { origin: "https://a.example", apiUrl: "https://a.example", edgeUrl: "https://a.example", webUrl: "https://a.example" };

class Mem implements Storage {
  m = new Map<string, string>();
  get length() { return this.m.size; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
  clear() { this.m.clear(); }
}

describe("edition", () => {
  it("is cloud unless the server says self-hosted", () => {
    for (const c of [null, {}, { edition: "cloud" as const }]) { setEdition(c); expect(isSelfHosted()).toBe(false); }
    setEdition({ edition: "self-hosted" }); expect(isSelfHosted()).toBe(true);
    setEdition(null);
  });
  it("knows when the server can't send mail (older servers are assumed to)", () => {
    setEdition({ edition: "self-hosted", features: { magicLinkEmail: false } }); expect(serverSendsMail()).toBe(false);
    setEdition({ edition: "self-hosted" }); expect(serverSendsMail()).toBe(true);
    setEdition(null); expect(serverSendsMail()).toBe(true);
  });
});

describe("setup code", () => {
  beforeEach(() => clearSetupToken());
  it("leaves the address bar at once and is kept only in memory", () => {
    const replaceState = vi.fn();
    expect(captureSetupToken({ hash: "#setup=a%2Bb", pathname: "/app", search: "?x=1" }, { state: null, replaceState })).toBe(true);
    expect(replaceState).toHaveBeenCalledWith(null, "", "/app?x=1");
    expect(setupToken()).toBe("a+b");
  });
  it("leaves other hashes alone", () => {
    const replaceState = vi.fn();
    expect(captureSetupToken({ hash: "#account", pathname: "/", search: "" }, { state: null, replaceState })).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();
    captureSetupToken({ hash: "#account&setup=t", pathname: "/", search: "" }, { state: null, replaceState });
    expect(replaceState).toHaveBeenCalledWith(null, "", "/#account");
  });
  it("reads a pasted link or a bare code", () => {
    expect(parseSetupToken(" https://vixi.example.com/#setup=abc ")).toBe("abc");
    expect(parseSetupToken(" abc ")).toBe("abc");
  });
});

describe("switching server", () => {
  it("parks one server's drafts and outbox, restores the other's, and keeps preferences", () => {
    const s = new Mem();
    s.setItem("tavix:outbox", "for cloud"); s.setItem("vixi:locale", "fr");
    switchAccountStorage(s, null, A);
    expect(s.getItem("tavix:outbox")).toBeNull();
    s.setItem("tavix:outbox", "for A");
    switchAccountStorage(s, A, null);
    expect(s.getItem("tavix:outbox")).toBe("for cloud");
    switchAccountStorage(s, null, A);
    expect(s.getItem("tavix:outbox")).toBe("for A");
    expect(s.getItem("vixi:locale")).toBe("fr");
  });
  it("puts everything back when the host refuses", async () => {
    const s = new Mem();
    s.setItem("tavix:outbox", "for cloud");
    await expect(chooseServer({ current: null, choose: async () => { throw new Error("no"); } }, A, s)).rejects.toThrow("no");
    expect([...s.m]).toEqual([["tavix:outbox", "for cloud"]]);
  });
});
