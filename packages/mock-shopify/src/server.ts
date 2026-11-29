// Real node:http server speaking the same protocol as `mock.fetch`.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createMockShopify, type MockShopify, type MockShopifyOptions } from "./mock.js";
import { API_VERSION } from "./util.js";

export interface MockShopifyServer {
  /** Base URL, e.g. http://127.0.0.1:41234 */
  url: string;
  /** Full Admin GraphQL endpoint. */
  graphqlUrl: string;
  close(): Promise<void>;
  mock: MockShopify;
}

export async function startMockShopifyServer(opts: MockShopifyOptions & { port?: number; host?: string } = {}): Promise<MockShopifyServer> {
  const host = opts.host ?? "127.0.0.1";
  const mock = createMockShopify({ ...opts, anyHost: true });
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v.join(",") : v;
      const url = new URL(req.url ?? "/", "http://local");
      const r = mock.handle({ method: req.method ?? "GET", pathname: url.pathname, headers, body: Buffer.concat(chunks).toString("utf8") });
      if ("networkError" in r) { req.socket.destroy(); return; }
      res.writeHead(r.status, r.headers);
      res.end(r.body);
    });
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(opts.port ?? 0, host, resolve); });
  const port = (server.address() as AddressInfo).port;
  const url = `http://${host}:${port}`;
  mock.core.baseUrl = url;
  return {
    url, graphqlUrl: `${url}/admin/api/${API_VERSION}/graphql.json`, mock,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}
