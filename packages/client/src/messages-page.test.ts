// QA-030: history over 500 messages is reachable page by page.
import { describe, expect, it } from "vitest";
import { deviceKeyFromSeed, HermesClient, memoryStore } from "./index";

function client(seen: string[], body: unknown) {
  return new HermesClient({
    apiUrl: "https://api", edgeUrl: "https://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)),
    device: { name: "t", platform: "web" },
    fetch: (async (url: string) => { seen.push(url); return new Response(JSON.stringify(body)); }) as unknown as typeof fetch,
  });
}
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1, role: "user", content: "m" }));

describe("messagesPage", () => {
  it("says there is more when the instance filled its limit, and asks for an older page by offset", async () => {
    const seen: string[] = [];
    const c = client(seen, { data: rows(3), pagination: { limit: 3, offset: 0, order: "latest", returned: 3 } });
    expect((await c.messagesPage("s")).more).toBe(true);
    await c.messagesPage("s", { offset: 3, limit: 3 });
    expect(seen[1]).toContain("offset=3");
    expect(seen[1]).toContain("limit=3");
    expect(seen[1]).toContain("order=latest");   // a limit alone reads the oldest rows
  });
  it("is the last page when it came back short, or when the total is reached", async () => {
    expect((await client([], { data: rows(2), pagination: { limit: 500, offset: 0, returned: 2 } }).messagesPage("s")).more).toBe(false);
    expect((await client([], { data: rows(2), pagination: { limit: 2, offset: 2, total: 4 } }).messagesPage("s", { offset: 2 })).more).toBe(false);
    expect((await client([], rows(2)).messagesPage("s")).more).toBe(false);
  });
  it("reads the whole chat, compacted rows included (context UX-1)", async () => {
    const seen: string[] = [];
    await client(seen, { data: rows(1) }).messagesPage("s", { offset: 10 });
    expect(seen[0]).toContain("include_compacted=true");
    expect(seen[0]).toContain("inline_images=false");
  });
  it("history() carries it", async () => {
    const c = client([], { data: rows(2), pagination: { limit: 2, returned: 2 } });
    expect((await c.history("s")).more).toBe(true);
  });
});
