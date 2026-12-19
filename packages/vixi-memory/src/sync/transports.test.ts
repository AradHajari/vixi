import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { createS3Transport, EMPTY_SHA256, signV4 } from "./s3.ts";
import { createFolderTransport, createHttpTransport } from "./transports.ts";

const servers: Array<NodeHttp.Server> = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

const listen = async (
  handler: (
    request: NodeHttp.IncomingMessage,
    body: Buffer,
    response: NodeHttp.ServerResponse,
  ) => void,
) => {
  const server = NodeHttp.createServer((request, response) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => handler(request, Buffer.concat(chunks), response));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
};

describe("folder transport", () => {
  it("writes atomically and ignores temp files and iCloud placeholders", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "memory-folder-"));
    const transport = createFolderTransport(dir);
    await transport.put("ops/deviceaa/a.enc", new Uint8Array([1, 2]));
    await transport.put("devices/deviceaa.json.enc", new Uint8Array([3]));
    NodeFS.writeFileSync(NodePath.join(dir, "ops/deviceaa/.b.enc.icloud"), "");
    NodeFS.writeFileSync(NodePath.join(dir, "ops/deviceaa/c.enc.1234.tmp"), "");
    expect((await transport.list("ops/")).map((item) => item.key)).toEqual(["ops/deviceaa/a.enc"]);
    expect((await transport.list("devices/")).map((item) => item.key)).toEqual([
      "devices/deviceaa.json.enc",
    ]);
    expect(await transport.get("ops/deviceaa/a.enc")).toEqual(new Uint8Array([1, 2]));
    expect(await transport.get("ops/deviceaa/missing.enc")).toBeNull();
    expect(await transport.list("nothing/")).toEqual([]);
    await expect(transport.put("../escape", new Uint8Array())).rejects.toThrow(/Invalid/);
  });
});

describe("http transport", () => {
  it("lists, gets and puts with a bearer token", async () => {
    const objects = new Map<string, Buffer>();
    const url = await listen((request, body, response) => {
      if (request.headers.authorization !== "Bearer secret") {
        response.writeHead(401).end();
        return;
      }
      const parsed = new URL(request.url!, "http://x");
      if (parsed.pathname === "/base/list") {
        const prefix = parsed.searchParams.get("prefix") ?? "";
        const items = [...objects]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, value]) => ({ key, size: value.length, modifiedAt: 1 }));
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(items));
        return;
      }
      const key = decodeURIComponent(parsed.pathname.replace(/^\/base\/o\//, ""));
      if (request.method === "PUT") {
        objects.set(key, body);
        response.writeHead(204).end();
      } else if (objects.has(key)) response.writeHead(200).end(objects.get(key));
      else response.writeHead(404).end();
    });
    const transport = createHttpTransport(`${url}/base/`, "secret");
    expect(transport.label).toBe(`${new URL(url).host}/base`);
    await transport.put("ops/deviceaa/x.enc", new Uint8Array([9, 8, 7]));
    expect(await transport.list("ops/")).toEqual([
      { key: "ops/deviceaa/x.enc", size: 3, modifiedAt: 1 },
    ]);
    expect(await transport.get("ops/deviceaa/x.enc")).toEqual(new Uint8Array([9, 8, 7]));
    expect(await transport.get("ops/deviceaa/y.enc")).toBeNull();
    await expect(createHttpTransport(`${url}/base`, "wrong").list("")).rejects.toThrow(/401/);
  });
});

describe("s3 transport", () => {
  // Examples from the AWS SigV4 S3 documentation ("Examples: Signature Calculations").
  const credentials = {
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    region: "us-east-1",
    service: "s3",
    host: "examplebucket.s3.amazonaws.com",
    payloadHash: EMPTY_SHA256,
    date: new Date("2013-05-24T00:00:00Z"),
  };

  it("matches the AWS GET Object test vector", () => {
    const headers = signV4({
      ...credentials,
      method: "GET",
      path: "/test.txt",
      query: [],
      headers: { Range: "bytes=0-9" },
    });
    expect(headers.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
    expect(headers["x-amz-date"]).toBe("20130524T000000Z");
  });

  it("matches the AWS list objects test vector", () => {
    const headers = signV4({
      ...credentials,
      method: "GET",
      path: "/",
      query: [
        ["prefix", "J"],
        ["max-keys", "2"],
      ],
      headers: {},
    });
    expect(headers.authorization).toContain(
      "Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
    );
  });

  it("uses path-style ListObjectsV2, GetObject and PutObject under a prefix", async () => {
    const objects = new Map<string, Buffer>();
    const seen: Array<string> = [];
    const url = await listen((request, body, response) => {
      seen.push(`${request.method} ${request.url}`);
      if (!String(request.headers.authorization).startsWith("AWS4-HMAC-SHA256 Credential=AK/")) {
        response.writeHead(403).end();
        return;
      }
      const parsed = new URL(request.url!, "http://x");
      if (parsed.pathname === "/bucket") {
        const prefix = parsed.searchParams.get("prefix") ?? "";
        const contents = [...objects]
          .filter(([key]) => key.startsWith(prefix))
          .map(
            ([key, value]) =>
              `<Contents><Key>${key}</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified><Size>${value.length}</Size></Contents>`,
          )
          .join("");
        response
          .writeHead(200)
          .end(`<ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`);
        return;
      }
      const key = decodeURIComponent(parsed.pathname.replace(/^\/bucket\//, ""));
      if (request.method === "PUT") {
        objects.set(key, body);
        response.writeHead(200).end();
      } else if (objects.has(key)) response.writeHead(200).end(objects.get(key));
      else response.writeHead(404).end();
    });
    const transport = createS3Transport({
      transport: "s3",
      endpoint: url,
      bucket: "bucket",
      prefix: "memory",
      accessKeyId: "AK",
      secretAccessKey: "SK",
    });
    expect(transport.label).toBe(`${new URL(url).host}/bucket/memory`);
    await transport.put("ops/deviceaa/x.enc", new Uint8Array([1]));
    expect(await transport.list("ops/")).toEqual([
      { key: "ops/deviceaa/x.enc", size: 1, modifiedAt: Date.parse("2026-01-01T00:00:00.000Z") },
    ]);
    expect(await transport.get("ops/deviceaa/x.enc")).toEqual(new Uint8Array([1]));
    expect(await transport.get("ops/deviceaa/none.enc")).toBeNull();
    expect(seen[0]).toBe("PUT /bucket/memory/ops/deviceaa/x.enc");
    expect(seen[1]).toBe("GET /bucket?list-type=2&prefix=memory%2Fops%2F");
  });
});
