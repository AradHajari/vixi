import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { openNodeSqlite } from "../core/adapters/nodeSqlite.ts";
import { MemoryStore } from "../core/store.ts";
import {
  BGE_SMALL,
  backfillEmbeddings,
  basicTokenize,
  createOnnxEmbedder,
  createWordPieceTokenizer,
  downloadModelFiles,
  parseVocab,
} from "./index.ts";

const VOCAB = [
  "[PAD]",
  "[UNK]",
  "[CLS]",
  "[SEP]",
  "un",
  "##aff",
  "##able",
  "hello",
  "world",
  ",",
  "!",
  "cafe",
  "中",
  "文",
  "run",
  "##ning",
  "##s",
].join("\n");

const tempDir = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "memory-embed-"));

describe("wordpiece tokenizer", () => {
  const tokenizer = createWordPieceTokenizer(parseVocab(`${VOCAB}\n`));

  it("lowercases, strips accents and splits punctuation and CJK", () => {
    expect(basicTokenize("Héllo,  WORLD!\tCafé 中文")).toEqual([
      "hello",
      ",",
      "world",
      "!",
      "cafe",
      "中",
      "文",
    ]);
    expect(basicTokenize("a\u0000b\u200bc")).toEqual(["abc"]);
  });

  it("encodes greedy longest-match pieces between [CLS] and [SEP]", () => {
    expect(tokenizer.encode("Hello, unaffable world!").ids).toEqual([2, 7, 9, 4, 5, 6, 8, 10, 3]);
    expect(tokenizer.encode("runnings").ids).toEqual([2, 14, 15, 16, 3]);
    expect(tokenizer.encode("helloz xyz").ids).toEqual([2, 1, 1, 3]);
    expect(tokenizer.encode("").ids).toEqual([2, 3]);
  });

  it("truncates to the maximum length including special tokens", () => {
    const ids = tokenizer.encode(Array.from({ length: 20 }, () => "hello").join(" "), 8).ids;
    expect(ids).toEqual([2, 7, 7, 7, 7, 7, 7, 3]);
  });
});

describe("model download", () => {
  const good = Buffer.from("verified model bytes");
  const vocab = Buffer.from("[PAD]\n[UNK]\n");
  const sha = (bytes: Buffer) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
  let server: NodeHttp.Server;
  let baseUrl = "";

  beforeAll(async () => {
    server = NodeHttp.createServer((request, response) => {
      const body =
        request.url === "/m/model.bin" ? good : request.url === "/m/vocab.txt" ? vocab : null;
      if (body === null) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { "content-length": body.length }).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}/m`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("writes verified files atomically and reports progress", async () => {
    const dir = tempDir();
    const progress: Array<[number, number]> = [];
    await downloadModelFiles({
      dir,
      baseUrl,
      files: [
        { name: "model.bin", remote: "model.bin", sha256: sha(good), size: good.length },
        { name: "vocab.txt", remote: "vocab.txt", sha256: sha(vocab), size: vocab.length },
      ],
      onProgress: (done, total) => progress.push([done, total]),
    });
    expect(NodeFS.readFileSync(NodePath.join(dir, "model.bin"))).toEqual(good);
    expect(NodeFS.readdirSync(dir).sort()).toEqual(["model.bin", "vocab.txt"]);
    expect(progress.at(-1)).toEqual([good.length + vocab.length, good.length + vocab.length]);
  });

  it("fails closed on a checksum mismatch, leaving no file behind", async () => {
    const dir = tempDir();
    await expect(
      downloadModelFiles({
        dir,
        baseUrl,
        files: [
          { name: "model.bin", remote: "model.bin", sha256: "0".repeat(64), size: good.length },
        ],
      }),
    ).rejects.toThrow(/failed verification/);
    expect(NodeFS.readdirSync(dir)).toEqual([]);
  });

  it("fails on an HTTP error", async () => {
    const dir = tempDir();
    await expect(
      downloadModelFiles({
        dir,
        baseUrl,
        files: [{ name: "x.bin", remote: "missing.bin", sha256: sha(good), size: good.length }],
      }),
    ).rejects.toThrow(/HTTP 404/);
    expect(NodeFS.readdirSync(dir)).toEqual([]);
  });

  it("returns no embedder when the model is absent and downloading is off", async () => {
    expect(await createOnnxEmbedder({ modelsDir: tempDir() })).toBeNull();
  });
});

describe("backfill", () => {
  it("embeds every active memory the store lacks a vector for", async () => {
    const store = MemoryStore.open({ storage: openNodeSqlite(":memory:"), deviceId: "test" });
    const topics = ["Lisbon", "Rust", "pnpm", "Obsidian", "espresso"];
    for (const topic of topics) {
      store.remember({ statement: `The user cares a lot about ${topic}.`, origin: "user" }, {});
    }
    const embedded: Array<number> = [];
    const embedder = {
      model: "fake",
      dim: 2,
      embed: async (texts: ReadonlyArray<string>) => {
        embedded.push(texts.length);
        return texts.map(() => new Float32Array([1, 0]));
      },
    };
    expect(await backfillEmbeddings(store, embedder, { batch: 2 })).toBe(5);
    expect(embedded).toEqual([2, 2, 1]);
    expect(await backfillEmbeddings(store, embedder)).toBe(0);
  });
});

const E2E_DIR = process.env.MEMORY_ONNX_E2E;

describe.skipIf(E2E_DIR === undefined)(
  "bge-small end to end (MEMORY_ONNX_E2E=<models dir>)",
  () => {
    it("matches reference BERT tokenizations with the real vocabulary", () => {
      const dir = NodePath.join(E2E_DIR!, BGE_SMALL.dirName);
      const tokenizer = createWordPieceTokenizer(
        parseVocab(NodeFS.readFileSync(NodePath.join(dir, "vocab.txt"), "utf8")),
      );
      expect(tokenizer.encode("Hello, world!").ids).toEqual([101, 7592, 1010, 2088, 999, 102]);
      expect(tokenizer.encode("I'm running").ids).toEqual([101, 1045, 1005, 1049, 2770, 102]);
      // Hugging Face gives `una ##ffa ##ble`, not the README's illustrative `un ##aff ##able`.
      expect(tokenizer.encode("unaffable").ids).toEqual([101, 14477, 20961, 3468, 102]);
    });

    it("puts similar sentences closer than dissimilar ones", async () => {
      const embedder = await createOnnxEmbedder({ modelsDir: E2E_DIR! });
      expect(embedder).not.toBeNull();
      const [a, b, c] = await embedder!.embed([
        "I prefer pnpm over npm for JavaScript projects.",
        "Use pnpm, not npm, to install packages.",
        "My cat sleeps on the windowsill in the afternoon.",
      ]);
      const dot = (x: Float32Array, y: Float32Array) => x.reduce((sum, v, i) => sum + v * y[i]!, 0);
      expect(a!.length).toBe(384);
      expect(dot(a!, a!)).toBeCloseTo(1, 4);
      expect(dot(a!, b!)).toBeGreaterThan(dot(a!, c!) + 0.1);
      const query = await embedder!.embedQuery("which package manager?");
      expect(dot(query, a!)).toBeGreaterThan(dot(query, c!));
    });
  },
);
