// Item 121: the connection itself refuses a non-public address (a TTL-0 rebinding name passes the pre-fetch check, then
// resolves private when fetch looks it up again). "localhost" stands in for the rebound name.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publicOnlyDispatcher } from "../src/lib/ssrf";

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
