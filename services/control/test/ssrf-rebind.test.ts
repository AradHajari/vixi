// Item 121: the connection itself refuses a non-public address (a TTL-0 rebinding name passes the pre-fetch check, then
// resolves private when fetch looks it up again). "localhost" stands in for the rebound name.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Ctx } from "../src/context";
import { isPrivateAddress, publicOnlyDispatcher } from "../src/lib/ssrf";
import { caldavFetch } from "../src/services/calendar/accounts";

const srv = http.createServer((_req, res) => res.end("internal"));
let port = 0;
beforeAll(async () => { await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); port = (srv.address() as AddressInfo).port; });
afterAll(() => { srv.close(); });

describe("publicOnlyDispatcher", () => {
  it("refuses to connect when the name resolves to a private address at connect time", async () => {
    expect(await (await fetch(`http://localhost:${port}/`)).text()).toBe("internal"); // reachable without the guard
    const err = await fetch(`http://localhost:${port}/`, { dispatcher: publicOnlyDispatcher() } as RequestInit).then(() => null, (e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String((err as Error & { cause?: unknown }).cause)).toMatch(/non-public address/);
  });

  it("works with a v1-handler fetch (Node 22's bundled undici 6, the control image): no 'invalid onRequestStart method'", async () => {
    // What Node 22's global fetch hands a dispatcher: a legacy handler (onConnect/onHeaders/onData/onComplete/onError).
    const err = await new Promise<Error>((resolve, reject) => {
      try {
        publicOnlyDispatcher().dispatch({ origin: `http://localhost:${port}`, path: "/", method: "GET" }, {
          onConnect() {}, onHeaders() { return true; }, onData() { return true; },
          onComplete() { reject(new Error("connected to a private address")); },
          onError(e: Error) { resolve(e); },
        } as never);
      } catch (e) { reject(e); }
    });
    expect(String(err)).toMatch(/non-public address/);
  });
});

describe("caldavFetch", () => {
  it("refuses http and private addresses before sending, and pins the connection to a public one", async () => {
    const sent: Array<{ url: string; init: RequestInit }> = [];
    const ctx = { env: {}, fetch: async (url: string, init: RequestInit) => { sent.push({ url, init }); return new Response("ok"); } } as unknown as Ctx;
    const f = caldavFetch(ctx);
    for (const url of [`http://localhost:${port}/`, "https://127.0.0.1/", "https://169.254.169.254/latest/", "https://[::1]/", "https://10.0.0.5/dav"]) {
      await expect(f(url)).rejects.toThrow(/public https URL/);
    }
    expect(sent).toEqual([]);
    await f("https://93.184.215.14/dav/", { method: "PROPFIND" });
    expect(sent[0]!.init).toMatchObject({ method: "PROPFIND", redirect: "manual", dispatcher: publicOnlyDispatcher() });
  });
});

describe("isPrivateAddress", () => {
  it("sees private IPv4 inside IPv6 and the other non-public IPv6 ranges", () => {
    for (const ip of ["::7f00:1", "::127.0.0.1", "::a00:5", "::ffff:0:10.0.0.1", "::ffff:0:a00:1", "2002:a9fe:a9fe::1", "2002:7f00:1::", "fec0::1",
      "2001:0:4136:e378::1", "100::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::1", "::", "fd00::1", "fe80::1", "[::1]", "10.1.2.3", "169.254.169.254"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["2606:4700::1111", "2a00:1450:4001::200e", "2002:5db8:d70e::1", "::ffff:93.184.215.14", "1.1.1.1", "2001:4860:4860::8888"]) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });
});
