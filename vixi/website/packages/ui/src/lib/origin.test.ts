import { describe, expect, it } from "vitest";
import type { ComputerNode } from "@hermes/client";
import { localNodeReader, originFrom, originSettled, resolveOrigin, type LocalNode } from "./origin";

const node = (id: string, node_id: string, over: Partial<ComputerNode> = {}): ComputerNode => ({ id, node_id, name: "Studio", os: "macos", online: true, last_seen: null, caps: [], ...over });
const local: LocalNode = { nodeId: "n1", name: "studio.local", os: "macos" };

describe("where a new chat runs", () => {
  it("this computer when the shell's node is in the computers list, else the cloud", () => {
    expect(originFrom([node("dev1", "n1")], local)).toEqual({ kind: "node", deviceId: "dev1", name: "Studio", os: "macos" });
    expect(originFrom([node("dev2", "other")], local).kind).toBe("cloud");
    expect(originFrom(null, local).kind).toBe("cloud");
    expect(originFrom([node("dev1", "n1")], null).kind).toBe("cloud");
  });

  it("a failed first lookup is not kept: the shell is asked again and the answer changes", async () => {
    let n = 0;
    const reader = localNodeReader({ localNode: async () => { n++; if (n === 1) throw new Error("shell starting"); return local; } });
    expect(await reader.get()).toBeNull();
    expect(reader.settled()).toBe(false);
    expect(originSettled(reader, "live")).toBe(false);   // "cloud" would only be a guess: resolve again before creating a chat
    expect(await reader.get()).toEqual(local);
    expect(reader.settled()).toBe(true);
    expect(await reader.get()).toEqual(local);
    expect(n).toBe(2);                                    // a good answer is kept
    expect(originSettled(reader, "paired")).toBe(false);  // the node is known but the computers never came from the instance
    expect(originSettled(reader, "live")).toBe(true);
  });

  it("web and mobile, and a desktop shell with no node paired, are settled as cloud", async () => {
    const web = localNodeReader({});
    expect(web.has).toBe(false);
    expect(originSettled(web, null)).toBe(true);
    const unpaired = localNodeReader({ localNode: async () => null });
    await unpaired.get();
    expect(originSettled(unpaired, null)).toBe(true);
  });

  it("resolveOrigin (one-shot) falls back to the cloud on any failure", async () => {
    expect((await resolveOrigin({ computers: async () => [node("dev1", "n1")] }, { localNode: async () => local })).deviceId).toBe("dev1");
    expect((await resolveOrigin({ computers: async () => { throw new Error("x"); } }, { localNode: async () => local })).kind).toBe("cloud");
    expect((await resolveOrigin({ computers: async () => [] }, {})).kind).toBe("cloud");
  });
});
