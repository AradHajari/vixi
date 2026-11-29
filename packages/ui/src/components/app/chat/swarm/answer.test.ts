import { describe, expect, it, vi } from "vitest";
import { HermesApiError, type SwarmApproval } from "@hermes/client";
import { NO_CAPS } from "../../../../platform/host";
import { answerHelperAsk, confirmOnDevice, needsDeviceCheck, type AnswerDeps } from "./answer";

const ask = (over: Partial<SwarmApproval> = {}): SwarmApproval & { runId: string } => ({
  runId: "run_1", request_id: "req_1", member_id: "m_2", goal: "Check prices", command: "ls ~/flights", description: "Helper “Check prices” on Mac mini: list files", ...over,
});

function deps(over: Partial<AnswerDeps> & { approve?: AnswerDeps["host"]["approve"]; native?: boolean } = {}) {
  const calls: string[] = [];
  const client = {
    answerApproval: vi.fn(async (runId: string, choice: string, rid?: string | null, gen?: number) => { calls.push(`chat:${runId}:${choice}:${rid}:${gen}`); return { ok: true as const }; }),
    swarm: { approve: vi.fn(async (runId: string, rid: string, choice: string) => { calls.push(`swarm:${runId}:${rid}:${choice}`); return { ok: true }; }) },
  };
  const store = { reload: vi.fn() };
  const host = { caps: { ...NO_CAPS, nativeApproval: over.native ?? false }, approve: over.approve };
  const d: AnswerDeps = { client, host, store, onError: vi.fn(), ...over };
  return { d, calls, client, store };
}

describe("needsDeviceCheck", () => {
  it("follows the server's sensitive flag, hold, else the word check (not the helper's goal)", () => {
    expect(needsDeviceCheck({ hold: true, sensitive: false })).toBe(true);
    expect(needsDeviceCheck({ sensitive: true, command: "ls" })).toBe(true);
    expect(needsDeviceCheck({ sensitive: false, command: "git merge main" })).toBe(false);
    expect(needsDeviceCheck({ command: "git merge main" })).toBe(true);
    expect(needsDeviceCheck({ description: "Helper “Deploy the site” on Mac: list files", command: "ls" })).toBe(false);
    expect(needsDeviceCheck({ description: "rm -rf build", command: "rm -rf build" })).toBe(false);
    expect(needsDeviceCheck({ description: "delete the old builds" })).toBe(true);
  });
});

describe("confirmOnDevice", () => {
  it("asks the device only on hosts that have it, and only when the card needs it", async () => {
    const approve = vi.fn(async () => "once" as const);
    expect(await confirmOnDevice({ caps: { ...NO_CAPS, nativeApproval: false }, approve }, { sensitive: true }, "Confirm")).toBe(true);
    expect(approve).not.toHaveBeenCalled();
    expect(await confirmOnDevice({ caps: { ...NO_CAPS, nativeApproval: true }, approve }, { sensitive: false }, "Confirm")).toBe(true);
    expect(approve).not.toHaveBeenCalled();
    expect(await confirmOnDevice({ caps: { ...NO_CAPS, nativeApproval: true }, approve }, { sensitive: true, description: "Helper “Pay” on Mac: pay the invoice" }, "Confirm")).toBe(true);
    expect(approve).toHaveBeenCalledWith({ title: "Confirm", body: "pay the invoice" });
  });
  it("cancel, deny or a failing sheet never allows", async () => {
    const caps = { ...NO_CAPS, nativeApproval: true };
    expect(await confirmOnDevice({ caps, approve: async () => null }, { hold: true }, "C")).toBe(false);
    expect(await confirmOnDevice({ caps, approve: async () => "deny" }, { hold: true }, "C")).toBe(false);
    expect(await confirmOnDevice({ caps, approve: async () => { throw new Error("no sheet"); } }, { hold: true }, "C")).toBe(false);
  });
});

describe("answerHelperAsk", () => {
  it("biometric first: a cancelled check sends nothing", async () => {
    const { d, calls } = deps({ native: true, approve: async () => null });
    expect(await answerHelperAsk(d, ask({ sensitive: true }), "once")).toBe("cancelled");
    expect(calls).toEqual([]);
  });
  it("deny never asks the device", async () => {
    const approve = vi.fn(async () => null);
    const { d, calls } = deps({ native: true, approve });
    expect(await answerHelperAsk(d, ask({ sensitive: true }), "deny")).toBe("ok");
    expect(approve).not.toHaveBeenCalled();
    expect(calls).toEqual(["swarm:run_1:req_1:deny"]);
  });
  it("a confirmed check goes on and sends", async () => {
    const { d, calls } = deps({ native: true, approve: async () => "once" });
    expect(await answerHelperAsk(d, ask({ hold: true }), "once")).toBe("ok");
    expect(calls).toEqual(["swarm:run_1:req_1:once"]);
  });
  it("the swarm route by default (the root turn is over), then reloads the run", async () => {
    const { d, calls, store } = deps({ liveRunId: "api_9" });
    expect(await answerHelperAsk(d, ask({ chat_run_id: "api_1", generation: 3 }), "session")).toBe("ok");
    expect(calls).toEqual(["swarm:run_1:req_1:session"]);
    expect(store.reload).toHaveBeenCalledWith("run_1");
  });
  it("the chat route only while this tab follows that root turn live", async () => {
    const { d, calls } = deps({ liveRunId: "api_1" });
    expect(await answerHelperAsk(d, ask({ chat_run_id: "api_1", generation: 3 }), "once")).toBe("ok");
    expect(calls).toEqual(["chat:api_1:once:req_1:3"]);
    const f = deps({ liveRunId: "api_1", followLive: () => false });
    await answerHelperAsk(f.d, ask({ chat_run_id: "api_1" }), "once");
    expect(f.calls).toEqual(["swarm:run_1:req_1:once"]);
  });
  it("chat route 404 run_not_found (turn ended) falls back to the swarm route", async () => {
    const { d, calls, client } = deps({ liveRunId: "api_1" });
    client.answerApproval.mockRejectedValueOnce(new HermesApiError(404, "run_not_found", "gone"));
    expect(await answerHelperAsk(d, ask({ chat_run_id: "api_1" }), "once")).toBe("ok");
    expect(calls).toEqual(["swarm:run_1:req_1:once"]);
  });
  it("chat route 409 (already answered) is elsewhere", async () => {
    const { d, client, store } = deps({ liveRunId: "api_1" });
    client.answerApproval.mockResolvedValueOnce({ ok: false } as never);
    expect(await answerHelperAsk(d, ask({ chat_run_id: "api_1" }), "once")).toBe("elsewhere");
    expect(client.swarm.approve).not.toHaveBeenCalled();
    expect(store.reload).toHaveBeenCalled();
  });
  it("swarm route 404 not_pending / 409 → elsewhere + reload, never an error toast", async () => {
    for (const [code, st] of [["not_pending", 404], ["already_answered", 409]] as const) {
      const { d, client, store } = deps();
      client.swarm.approve.mockRejectedValueOnce(new HermesApiError(st, code, "x"));
      expect(await answerHelperAsk(d, ask(), "once")).toBe("elsewhere");
      expect(store.reload).toHaveBeenCalledWith("run_1");
      expect(d.onError).not.toHaveBeenCalled();
    }
  });
  it("a real failure is an error the caller toasts; the card stays open", async () => {
    const { d, client } = deps();
    const boom = new HermesApiError(502, "bad_gateway", "down");
    client.swarm.approve.mockRejectedValueOnce(boom);
    expect(await answerHelperAsk(d, ask(), "once")).toBe("error");
    expect(d.onError).toHaveBeenCalledWith(boom);
  });
});
