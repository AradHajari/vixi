import { describe, expect, it } from "vitest";
import { bestEffort, runWipe } from "./wipeCore";

describe("runWipe", () => {
  it("runs every step even when some fail, and reports the failures", async () => {
    const ran: string[] = [];
    const failed = await runWipe({
      spotlight: () => { ran.push("spotlight"); throw new Error("native"); },
      queue: async () => { ran.push("queue"); },
      notifications: async () => { ran.push("notifications"); throw new Error("denied"); },
      storage: async () => { ran.push("storage"); },
    });
    expect(ran.sort()).toEqual(["notifications", "queue", "spotlight", "storage"]);
    expect(failed).toEqual(["notifications", "spotlight"]);
  });
});

describe("bestEffort", () => {
  it("never throws and never waits longer than the limit", async () => {
    expect(await bestEffort(async () => { throw new TypeError("Network request failed"); }, 50)).toBe("failed");
    expect(await bestEffort(() => new Promise(() => {}), 20)).toBe("timeout");
    expect(await bestEffort(async () => 1, 50)).toBe("ok");
  });
});
