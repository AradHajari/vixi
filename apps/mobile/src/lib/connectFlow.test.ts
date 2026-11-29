import { describe, expect, it, vi } from "vitest";
import type { Connection } from "@hermes/client";
import { settleOAuth, type SettleDeps } from "./connectFlow";

const conn = (state: Connection["state"], extra: Partial<Connection> = {}) => ({ id: "google", state, ...extra }) as Connection;

function deps(reads: Array<Connection | null | Error>) {
  let i = 0;
  const d = {
    read: vi.fn(async () => { const r = reads[Math.min(i++, reads.length - 1)]!; if (r instanceof Error) throw r; return r; }),
    cancel: vi.fn(async () => ({})),
    sleep: vi.fn(async () => {}),
  };
  return d satisfies SettleDeps;
}

describe("settleOAuth", () => {
  it("dismiss then connected on the second read is connected, no cancel", async () => {
    const d = deps([conn("connecting"), conn("connected")]);
    const out = await settleOAuth(d, { id: "google", flowId: "f", browser: "dismiss" });
    expect(out.kind).toBe("connected");
    expect(d.cancel).not.toHaveBeenCalled();
  });
  it("cancel with the flow open the whole window cancels once", async () => {
    const d = deps([conn("connecting"), conn("connecting"), conn("connecting"), conn("not_connected")]);
    const out = await settleOAuth(d, { id: "google", flowId: "f", browser: "cancel" });
    expect(out.kind).toBe("cancelled");
    expect(d.cancel).toHaveBeenCalledTimes(1);
    expect(d.cancel).toHaveBeenCalledWith("google", "f");
  });
  it("success and connected first read: no sleep, no cancel", async () => {
    const d = deps([conn("connected")]);
    expect((await settleOAuth(d, { id: "google", browser: "success" })).kind).toBe("connected");
    expect(d.sleep).not.toHaveBeenCalled();
    expect(d.cancel).not.toHaveBeenCalled();
  });
  it("a reconnect that stays connected with needsReconnect is cancelled and never cancels the server", async () => {
    const d = deps([conn("connected", { needsReconnect: true })]);
    const out = await settleOAuth(d, { id: "google", flowId: "f", browser: "cancel" });
    expect(out.kind).toBe("cancelled");
    expect(d.cancel).not.toHaveBeenCalled();
  });
  it("an abandoned reconnect (needs_attention) is cancelled without a cancel call", async () => {
    const d = deps([conn("needs_attention")]);
    expect((await settleOAuth(d, { id: "google", flowId: "f", browser: "dismiss" })).kind).toBe("cancelled");
    expect(d.cancel).not.toHaveBeenCalled();
  });
  it("reads that throw end cancelled, no cancel, no throw", async () => {
    const d = deps([new Error("offline")]);
    const out = await settleOAuth(d, { id: "google", flowId: "f", browser: "dismiss" });
    expect(out).toEqual({ kind: "cancelled", connection: null });
    expect(d.cancel).not.toHaveBeenCalled();
  });
  it("without a flow id there is no cancel call", async () => {
    const d = deps([conn("connecting")]);
    expect((await settleOAuth(d, { id: "google", browser: "cancel" })).kind).toBe("cancelled");
    expect(d.cancel).not.toHaveBeenCalled();
  });
  it("a callback that wins the race during cancel is connected", async () => {
    const d = deps([conn("connecting"), conn("connecting"), conn("connecting"), conn("connected")]);
    expect((await settleOAuth(d, { id: "google", flowId: "f", browser: "cancel" })).kind).toBe("connected");
  });
});
