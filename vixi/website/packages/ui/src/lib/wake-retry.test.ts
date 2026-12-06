import { describe, expect, it } from "vitest";
import { HermesApiError } from "@hermes/client";
import { retryWhileWaking, wakeReadDelayMs } from "./chat-core";

const unavailable = (status = 503, retryAfterMs?: number) => Object.assign(new HermesApiError(status, "instance_unavailable", "your Vixi did not come up in time"), { retryAfterMs });

describe("a read of the instance that meets 'not up yet'", () => {
  it("waits and tries again (Retry-After honoured, capped), then returns the answer", async () => {
    let calls = 0; const waits: number[] = []; let waiting = 0;
    const r = await retryWhileWaking(async () => { if (++calls < 4) throw unavailable(503, 5000); return "ok"; }, { sleep: async (ms) => { waits.push(ms); }, onWaiting: () => { waiting++; } });
    expect(r).toBe("ok");
    expect(waits).toEqual([5000, 5000, 5000]);
    expect(waiting).toBe(1);
    expect(wakeReadDelayMs(0, unavailable(503, 60_000))).toBe(15_000);
    expect(wakeReadDelayMs(0)).toBe(3000);
  });
  it("gives up with the last error after the patience (the calm error + Try again), and never retries other errors", async () => {
    let t = 0; let calls = 0;
    await expect(retryWhileWaking(async () => { calls++; throw unavailable(429); }, { patienceMs: 120_000, now: () => t, sleep: async (ms) => { t += ms; } })).rejects.toMatchObject({ code: "instance_unavailable" });
    expect(t).toBeGreaterThanOrEqual(120_000);
    let n = 0;
    await expect(retryWhileWaking(async () => { n++; throw new HermesApiError(404, "not_found", "gone"); }, { sleep: async () => undefined })).rejects.toMatchObject({ status: 404 });
    expect(n).toBe(1);
  });
  it("stops at once when the chat was left", async () => {
    let n = 0;
    await expect(retryWhileWaking(async () => { n++; throw unavailable(); }, { stop: () => true, sleep: async () => undefined })).rejects.toBeInstanceOf(HermesApiError);
    expect(n).toBe(1);
  });
});
