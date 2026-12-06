import { afterEach, describe, expect, it } from "vitest";

describe("zod jitless", () => {
  const original = globalThis.Function;
  afterEach(() => { globalThis.Function = original; });

  it("parses objects without probing eval (no CSP violation under the web app's policy)", async () => {
    await import("./zod-jitless");
    let probes = 0;
    globalThis.Function = new Proxy(original, { apply(t, self, args) { probes++; return Reflect.apply(t, self, args); }, construct(t, args) { probes++; return Reflect.construct(t, args); } });
    const { z } = await import("zod");
    expect(z.object({ a: z.string(), b: z.number() }).parse({ a: "x", b: 1 })).toEqual({ a: "x", b: 1 });
    expect(probes).toBe(0);
    expect((globalThis as { __zod_globalConfig?: { jitless?: boolean } }).__zod_globalConfig?.jitless).toBe(true);
  });
});
