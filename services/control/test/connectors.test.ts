// E1.2 connectors against recorded API fixtures (Slack, Notion) and the in-memory Drive, plus the pure pieces
// (chunker, embedder, keyword query, extraction, LiteLLM request shapes). No database needed.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SourceAcl } from "../src/services/knowledge/acl";
import { MemoryBlobStore } from "../src/services/knowledge/blobs";
import { chunkText, estimateTokens } from "../src/services/knowledge/chunk";
import { driveConnector, drivePermissionsToAcl } from "../src/services/knowledge/connectors/drive";
import { notionConnector } from "../src/services/knowledge/connectors/notion";
import { slackConnector } from "../src/services/knowledge/connectors/slack";
import type { ConnectorEnv } from "../src/services/knowledge/connectors/types";
import { uploadConnector } from "../src/services/knowledge/connectors/upload";
import { cosine, FakeEmbedder, LiteLLMEmbedder } from "../src/services/knowledge/embed";
import { htmlToText } from "../src/services/knowledge/extract";
import { FakeLlm, formatSources, LiteLLMChat } from "../src/services/knowledge/llm";
import { tsQuery } from "../src/services/knowledge/search";
import { FakeDrive } from "./fake-drive";

const fixture = (name: string) => JSON.parse(readFileSync(path.join(__dirname, "fixtures/knowledge", name), "utf8"));
const j = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function env(fetchImpl: typeof fetch, config: Record<string, unknown>, extra: Partial<ConnectorEnv> = {}): ConnectorEnv & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    fetch: (async (u: RequestInfo | URL, init?: RequestInit) => { calls.push(`${init?.method ?? "GET"} ${String(u)}`); expect((init?.headers as Record<string, string>).authorization).toBe("Bearer tok"); return fetchImpl(u, init); }) as typeof fetch,
    token: async () => "tok", config, source: { id: "s", orgId: "o", spaceId: "sp" }, orgDomains: ["acme.test"], blobs: new MemoryBlobStore(),
    spaceAudience: async () => ({ publicInOrg: true, users: [], groups: [] }), now: () => Date.parse("2026-10-17T00:00:00Z"), ...extra,
  };
}

// ---- Slack: recorded responses, replayed with the API's oldest/latest filtering.
function slackFetch() {
  const fx = fixture("slack.json");
  return (async (input: RequestInfo | URL) => {
    const u = new URL(String(input));
    const method = u.pathname.replace("/api/", "");
    const ch = u.searchParams.get("channel") ?? "";
    if (method === "conversations.info") return j(fx["conversations.info"][ch] ?? { ok: false, error: "channel_not_found" });
    if (method === "users.list") return j(fx["users.list"]);
    if (method === "conversations.members") return j(fx["conversations.members"][ch]);
    if (method === "conversations.replies") return j(fx["conversations.replies"][u.searchParams.get("ts")!]);
    if (method === "conversations.history") {
      const oldest = Number(u.searchParams.get("oldest") ?? 0);
      const latest = Number(u.searchParams.get("latest") ?? Infinity);
      const msgs = (fx["conversations.history"][ch] as Array<{ ts: string }>).filter((m) => Number(m.ts) > oldest && Number(m.ts) <= latest).reverse();
      return j({ ok: true, messages: msgs, has_more: false, response_metadata: { next_cursor: "" } });
    }
    return j({ ok: false, error: "unknown_method" });
  }) as typeof fetch;
}

describe("slack connector", () => {
  const day = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10);
  it("lists one document per channel-day, resolves people, inlines threads, maps the ACL", async () => {
    const e = env(slackFetch(), { channelIds: ["C0GENERAL", "G0LEADS", "bad id!"] });
    const c = slackConnector(e);
    const page = await c.listChanges(null);
    const ids = page.items.map((i) => i.externalId).sort();
    expect(ids).toEqual([`C0GENERAL:${day(1792058400)}`, `C0GENERAL:${day(1792144800)}`, `G0LEADS:${day(1792058500)}`].sort());
    expect(page.cursor).toEqual({ channels: { C0GENERAL: "1792144800.000400", G0LEADS: "1792058500.000500" } });
    expect(page.items.find((i) => i.externalId.startsWith("G0LEADS"))!.title).toBe(`#leads — ${day(1792058500)}`);
    const doc = page.items.find((i) => i.externalId === `C0GENERAL:${day(1792058400)}`)!;
    const { text } = await c.fetch(doc);
    expect(text).toContain(`# #general — ${day(1792058400)}`);
    expect(text).toContain("Ana Lima (10:00): Deploy freeze starts Friday at noon @Ben Ode");
    expect(text).toContain("  ↳ Ben Ode: Hotfixes still allowed with a second reviewer");
    expect(text).toContain("see the freeze page (https://wiki.acme.test/freeze)");
    expect(text).not.toContain("has joined the channel");
    expect(text).not.toContain("Freeze lifted");
    expect(await c.acl(doc)).toEqual({ publicInOrg: true, users: [], groups: [] });
    const lead = page.items.find((i) => i.externalId.startsWith("G0LEADS"))!;
    // Private channel: members with an email (deleted users drop out).
    expect(await c.acl(lead)).toEqual({ publicInOrg: false, users: ["ana@acme.test"], groups: [] });
    expect(await c.recheck(doc, "ana@acme.test", [])).toBeNull();
    expect((await c.bulkAcl!()).map((b) => b.prefix)).toEqual(["C0GENERAL:", "G0LEADS:"]);
    expect(e.calls.some((x) => x.includes("bad"))).toBe(false);
  });

  it("is incremental: the cursor skips messages already seen", async () => {
    const c = slackConnector(env(slackFetch(), { channelIds: ["C0GENERAL"] }));
    const next = await c.listChanges({ channels: { C0GENERAL: "1792144800.000400" } });
    expect(next.items).toEqual([]);
    const partial = await c.listChanges({ channels: { C0GENERAL: "1792062000.000200" } });
    expect(partial.items.map((i) => i.externalId)).toEqual(expect.arrayContaining([`C0GENERAL:${day(1792144800)}`]));
  });

  it("surfaces Slack API errors", async () => {
    const c = slackConnector(env(slackFetch(), { channelIds: ["C0MISSING"] }));
    await expect(c.listChanges(null)).rejects.toThrow(/channel_not_found/);
  });
});

// ---- Notion: recorded responses.
function notionFetch() {
  const fx = fixture("notion.json");
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    expect((init?.headers as Record<string, string>)["notion-version"]).toBe("2022-06-28");
    if (u.pathname === "/v1/search") { expect(init?.method).toBe("POST"); return j(fx.search); }
    if (u.pathname === "/v1/users") return j(fx.users);
    const b = /^\/v1\/blocks\/([^/]+)\/children$/.exec(u.pathname);
    if (b) return fx.blocks[b[1]!] ? j(fx.blocks[b[1]!]) : j({ object: "error", status: 404 }, 404);
    const p = /^\/v1\/pages\/([^/]+)$/.exec(u.pathname);
    if (p) return fx.pages[p[1]!] ? j(fx.pages[p[1]!]) : j({ object: "error", status: 404, code: "object_not_found" }, 404);
    return j({ object: "error", status: 404 }, 404);
  }) as typeof fetch;
}

describe("notion connector", () => {
  const root = "11111111-1111-4111-8111-111111111111";
  it("keeps pages under the shared root, drops archived and out-of-scope pages, reads blocks with headings", async () => {
    const c = notionConnector(env(notionFetch(), { rootPageId: root }));
    const page = await c.listChanges(null);
    const byId = Object.fromEntries(page.items.map((i) => [i.externalId, i]));
    expect(byId["11111111111141118111111111111111"]).toMatchObject({ title: "Wiki", deleted: false, ownerEmail: "ana@acme.test" });
    expect(byId["22222222222242228222222222222222"]).toMatchObject({ title: "Oncall guide", deleted: false, ownerEmail: "ben@acme.test" });
    expect(byId["33333333333343338333333333333333"]).toMatchObject({ title: "Escalation", deleted: false });
    expect(byId["44444444444444448444444444444444"]!.deleted).toBe(true);
    expect(byId["55555555555545558555555555555555"]!.deleted).toBe(true);
    expect(page.cursor).toEqual({ since: "2026-10-12T09:00:00.000Z" });
    const { text } = await c.fetch(byId["22222222222242228222222222222222"]!);
    expect(text).toContain("# Paging");
    expect(text).toContain("Page the primary first, then the secondary after 10 minutes.");
    expect(text).toContain("- Sev 1\nCall the incident commander.");
    expect(text).toContain("- [x] Update the status page");
    expect(text).not.toContain("Escalation");
    expect(await c.acl(byId["22222222222242228222222222222222"]!)).toEqual({ publicInOrg: false, users: ["ana@acme.test", "ben@acme.test"], groups: [] });
    expect((await c.listChanges(page.cursor)).items).toEqual([]);
  });

  it("live re-check: page still there and the person still a workspace member", async () => {
    const c = notionConnector(env(notionFetch(), { rootPageId: root }));
    const item = (id: string) => ({ externalId: id, title: "x" });
    expect(await c.recheck(item("22222222222242228222222222222222"), "ana@acme.test", [])).toBe(true);
    expect(await c.recheck(item("22222222222242228222222222222222"), "zed@acme.test", [])).toBe(false);
    expect(await c.recheck(item("44444444444444448444444444444444"), "ana@acme.test", [])).toBe(false);
    expect(await c.recheck(item("99999999999949998999999999999999"), "ana@acme.test", [])).toBe(false);
    expect(c.applyShare).toBeUndefined();
  });
});

describe("drive connector", () => {
  it("maps permissions: org domains and anyone are org-visible, other domains aren't", () => {
    expect(drivePermissionsToAcl([
      { type: "user", role: "reader", emailAddress: "Ana@Acme.test" }, { type: "group", role: "reader", emailAddress: "sales@acme.test" },
      { type: "domain", role: "reader", domain: "partner.test" }, { type: "user", role: "reader", emailAddress: "gone@acme.test", deleted: true },
    ], ["acme.test"])).toEqual({ publicInOrg: false, users: ["ana@acme.test"], groups: ["sales@acme.test"] } satisfies SourceAcl);
    expect(drivePermissionsToAcl([{ type: "domain", role: "reader", domain: "acme.test" }], ["acme.test"]).publicInOrg).toBe(true);
    expect(drivePermissionsToAcl([{ type: "anyone", role: "reader" }], []).publicInOrg).toBe(true);
  });

  it("crawls nested folders, exports Docs/Sheets, re-checks live by user, group and domain, and shares", async () => {
    const d = new FakeDrive();
    d.add({ id: "f2", name: "Sub", mimeType: "application/vnd.google-apps.folder", parents: ["f1"] });
    d.add({ id: "doc", name: "Plan", parents: ["f2"], content: "Ship in Q1.", permissions: [{ type: "group", role: "reader", emailAddress: "eng@acme.test" }] });
    d.add({ id: "sheet", name: "Budget", mimeType: "application/vnd.google-apps.spreadsheet", parents: ["f1"], content: "item,cost\nlaptops,1200", permissions: [{ type: "domain", role: "reader", domain: "acme.test" }] });
    const c = driveConnector(env(d.fetch, { folderIds: ["f1"] }));
    let cursor: Record<string, unknown> | null = null;
    const items = [];
    for (let i = 0; i < 5; i++) { const p = await c.listChanges(cursor); items.push(...p.items); cursor = p.cursor; if (!p.more) break; }
    expect(items.map((i) => i.externalId).sort()).toEqual(["doc", "sheet"]);
    expect(cursor).toMatchObject({ folders: ["f1", "f2"] });
    expect((await c.fetch(items.find((i) => i.externalId === "doc")!)).text).toBe("# Plan\n\nShip in Q1.");
    expect((await c.fetch(items.find((i) => i.externalId === "sheet")!)).text).toBe("item | cost\nlaptops | 1200");
    const doc = items.find((i) => i.externalId === "doc")!;
    expect(await c.recheck(doc, "eve@acme.test", ["eng", "eng@acme.test"])).toBe(true);
    expect(await c.recheck(doc, "mal@acme.test", [])).toBe(false);
    expect(await c.recheck(items.find((i) => i.externalId === "sheet")!, "anyone@acme.test", [])).toBe(true);
    expect(await c.recheck(items.find((i) => i.externalId === "sheet")!, "x@partner.test", [])).toBe(false);
    expect(await c.recheck({ externalId: "missing", title: "x" }, "eve@acme.test", [])).toBe(false);
    expect(await c.applyShare!(doc, "mal@acme.test")).toBe(true);
    expect(await c.recheck(doc, "mal@acme.test", [])).toBe(true);
    // Changes after the crawl: the share shows up as a change of "doc".
    const ch = await c.listChanges(cursor);
    expect(ch.items.map((i) => i.externalId)).toContain("doc");
  });
});

describe("upload connector", () => {
  it("extracts the stored file and uses the Space audience; always current", async () => {
    const e = env(fetch, {});
    await e.blobs.putBlob("k/1", new TextEncoder().encode("# Notes\n\nHello"), "text/markdown");
    const c = uploadConnector(e);
    expect((await c.fetch({ externalId: "1", title: "notes.md", mime: "text/markdown", meta: { blobKey: "k/1" } })).text).toBe("# Notes\n\nHello");
    expect(await c.acl({ externalId: "1", title: "x" })).toEqual({ publicInOrg: true, users: [], groups: [] });
    expect(await c.recheck({ externalId: "1", title: "x" }, "a@b.c", [])).toBe(true);
  });
});

describe("chunker", () => {
  it("TST-ent-002: text with no whitespace is cut so every chunk stays within the token budget", () => {
    const cs = chunkText("A".repeat(2_000_000), { maxTokens: 300, overlapTokens: 40 });
    expect(cs.length).toBeGreaterThan(1000);
    for (const c of cs) expect(c.tokens).toBeLessThanOrEqual(300);
    const punct = chunkText("{[".repeat(50_000), { maxTokens: 300, overlapTokens: 40 });
    for (const c of punct) expect(c.tokens).toBeLessThanOrEqual(300);
  });
  it("keeps heading paths, never crosses a heading, splits long sections within the token budget with overlap", () => {
    const long = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} explains one more detail about the escalation process.`).join(" ");
    const cs = chunkText(`# Runbook\n\nIntro line.\n\n## Paging\n\n${long}\n\n## Status page\n\nUpdate it every 30 minutes.`, { maxTokens: 120, overlapTokens: 30 });
    expect(cs[0]).toMatchObject({ heading: "Runbook", text: "Intro line." });
    const paging = cs.filter((c) => c.heading === "Runbook > Paging");
    expect(paging.length).toBeGreaterThan(3);
    for (const c of paging) expect(c.tokens).toBeLessThanOrEqual(120);
    const tail0 = paging[0]!.text.split(/(?<=\.)\s/).at(-1)!;
    expect(paging[1]!.text.startsWith(tail0)).toBe(true);
    expect(cs.at(-1)).toMatchObject({ heading: "Runbook > Status page", text: "Update it every 30 minutes." });
    expect(cs.map((c) => c.ord)).toEqual(cs.map((_, i) => i));
    expect(estimateTokens("hello world")).toBeGreaterThan(0);
  });
});

describe("embedder and keyword query", () => {
  it("FakeEmbedder is deterministic, 1024-dim, unit length, and similar text scores higher", async () => {
    const e = new FakeEmbedder();
    const [a, b, c, a2] = await e.embed(["travel per diem for meals", "what is the meal per diem when traveling", "rotate the deploy keys", "travel per diem for meals"]);
    expect(a).toHaveLength(1024);
    expect(a2).toEqual(a);
    expect(Math.abs(cosine(a!, a!) - 1)).toBeLessThan(1e-9);
    expect(cosine(a!, b!)).toBeGreaterThan(cosine(a!, c!));
  });

  it("tsQuery keeps only words (no tsquery syntax injection)", () => {
    expect(tsQuery("What's the per-diem? ) | !foo & bar:*")).toBe("per:* | diem:* | foo:* | bar:*");
    expect(tsQuery("policies")).toBe("policies:* | policy:*");
    expect(tsQuery("? ! &")).toBe("");
  });

  it("LiteLLMEmbedder posts to /embeddings with the alias and 1024 dims, and rejects other sizes", async () => {
    const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
    const f = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init!.body));
      seen.push({ url: String(u), body });
      return j({ data: body.input.map((_: string, i: number) => ({ index: i, embedding: new Array(body.dimensions).fill(i + 1) })) });
    }) as typeof fetch;
    const e = new LiteLLMEmbedder({ baseUrl: "http://proxy:4000/", apiKey: "sk-x", fetch: f, batch: 2 });
    const out = await e.embed(["a", "b", "c"], "query");
    expect(out).toHaveLength(3);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ url: "http://proxy:4000/embeddings", body: { model: "embed", dimensions: 1024, input: ["a", "b"] } });
    // Bedrock Titan (the default embed alias) 400s on input_type: it's only sent for a Cohere alias.
    expect(seen[0]!.body).not.toHaveProperty("input_type");
    const cohere = new LiteLLMEmbedder({ baseUrl: "http://proxy:4000/", apiKey: "sk-x", fetch: f, inputType: true });
    await cohere.embed(["q"], "query");
    expect(seen.at(-1)!.body).toMatchObject({ input_type: "search_query" });
    expect(Math.abs(cosine(out[0]!, out[0]!) - 1)).toBeLessThan(1e-9);
    const bad = new LiteLLMEmbedder({ baseUrl: "http://p", apiKey: "k", fetch: (async () => j({ data: [{ index: 0, embedding: [1, 2] }] })) as typeof fetch });
    await expect(bad.embed(["x"])).rejects.toThrow(/expected 1024/);
  });

  it("LiteLLMChat sends the system prompt and model alias", async () => {
    let body: Record<string, unknown> = {};
    const chat = new LiteLLMChat({ baseUrl: "http://p", apiKey: "k", model: "gemini-4-carbon", fetch: (async (_u: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init!.body)); return j({ choices: [{ message: { content: "Hi [1].\nCONFIDENCE: 0.8" } }] });
    }) as typeof fetch });
    const r = await chat.complete({ task: "answer", system: "S", messages: [{ role: "user", content: formatSources([{ n: 1, title: "T", text: "body" }]) }] });
    expect(r.text).toContain("Hi [1]");
    expect(body).toMatchObject({ model: "gemini-4-carbon", temperature: 0, messages: [{ role: "system", content: "S" }, { role: "user" }] });
    expect(await new FakeLlm().complete({ task: "answer", system: "", messages: [{ role: "user", content: "<question>zzz</question>" }] })).toEqual({ text: "I couldn't find this in the sources.\nCONFIDENCE: 0.1" });
  });
});

describe("extraction", () => {
  it("html → text keeps headings and lists, drops scripts, decodes entities", () => {
    expect(htmlToText("<script>evil()</script><h1>Title</h1><ul><li>One</li><li>Two &amp; three</li></ul><p>Caf&eacute; &#233;</p>"))
      .toBe("# Title\n\n- One\n- Two & three\n\nCaf&eacute; é");
  });
});
