import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  clearPairingDraft,
  parsePairingInput,
  readPairingDraft,
  writePairingDraft,
} from "../src/shared/pairing";
import type { Status } from "../src/shared/types";
import { Window } from "happy-dom";

describe("parsePairingInput", () => {
  it("parses a complete pairing URL", () => {
    expect(parsePairingInput("http://127.0.0.1:19990/pair?code=CG9Q-4NCZ")).toEqual({
      server: "http://127.0.0.1:19990",
      code: "CG9Q-4NCZ",
    });
  });
  it("parses a URL and separate code pasted together", () => {
    expect(parsePairingInput("https://vixi.test/pair http://ignored CG9Q-4NCZ")).toBeNull();
    expect(parsePairingInput("http://127.0.0.1:19990 CG9Q-4NCZ")).toEqual({
      server: "http://127.0.0.1:19990",
      code: "CG9Q-4NCZ",
    });
  });
  it("does not treat a plain code as a full link", () => {
    expect(parsePairingInput("CG9Q-4NCZ")).toEqual({ server: "", code: "CG9Q-4NCZ" });
    expect(parsePairingInput("nonsense")).toBeNull();
  });
});

describe("pairing draft persistence", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("uses session storage and clears both available stores", async () => {
    const session = new Map<string, unknown>();
    const local = new Map<string, unknown>();
    const area = (map: Map<string, unknown>) => ({
      get: vi.fn(async (key: string) => ({ [key]: map.get(key) })),
      set: vi.fn(async (value: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(value)) map.set(k, v);
      }),
      remove: vi.fn(async (key: string) => {
        map.delete(key);
      }),
    });
    const sessionArea = area(session);
    const localArea = area(local);
    vi.stubGlobal("chrome", { storage: { session: sessionArea, local: localArea } });
    await writePairingDraft({ serverUrl: "http://127.0.0.1:19990", code: "CG9Q-4NCZ" });
    expect(await readPairingDraft()).toEqual({
      serverUrl: "http://127.0.0.1:19990",
      code: "CG9Q-4NCZ",
    });
    await clearPairingDraft();
    expect(session.size).toBe(0);
    expect(local.size).toBe(0);
  });
});

describe("pair offer popup", () => {
  it("keeps manual entry collapsed behind its toggle", async () => {
    const window = new Window();
    vi.stubGlobal("window", window);
    vi.stubGlobal("document", window.document);
    vi.stubGlobal("navigator", window.navigator);
    vi.stubGlobal("chrome", {
      runtime: { sendMessage: vi.fn(async () => ({})) },
      storage: {
        session: { get: vi.fn(async () => ({})), set: vi.fn(), remove: vi.fn() },
        local: { get: vi.fn(async () => ({})), set: vi.fn(), remove: vi.fn() },
      },
    });
    const root = window.document.createElement("section") as unknown as HTMLElement;
    const status: Status = {
      phase: "unpaired",
      paused: false,
      deviceId: null,
      deviceName: "Chrome",
      server: "",
      registered: false,
      offer: { server: "http://127.0.0.1:19990", code: "CG9Q-4NCZ" },
      activity: null,
      error: null,
      connectedSince: null,
      reason: null,
      lastTest: null,
    };
    const { renderStatus } = await import("../src/shared/ui");
    renderStatus(root, status);
    expect(root.querySelector("#offer")).not.toBeNull();
    expect(root.querySelector("#pair-form")).not.toBeNull();
    expect(root.querySelector("details")?.open).toBe(false);
    expect(root.querySelector("#pair-server")?.getAttribute("value")).toBe(
      "http://127.0.0.1:19990",
    );
    expect(root.querySelector("#pair-code")?.getAttribute("value")).toBe("CG9Q-4NCZ");
    window.happyDOM.abort();
    vi.unstubAllGlobals();
  });
});
