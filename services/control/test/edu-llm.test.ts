// Edu migrations on a fresh DB, and the real LiteLLM clients (chat with images + JSON, judge cache, embeddings)
// against a fake proxy.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LiteLlmChat, LiteLlmEmbedder, LlmJudge } from "../src/services/edu/llm";
import { json, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
const seen: { url: string; body: any; auth: string }[] = [];
beforeAll(async () => {
  t = await makeApp({
    env: { MODEL_PROXY_URL: "http://litellm.test", LITELLM_MASTER_KEY: "sk-master" },
    fetch: (url, init) => {
      const body = init.body ? JSON.parse(String(init.body)) : null;
      seen.push({ url, body, auth: String((init.headers as Record<string, string>).authorization) });
      if (url.endsWith("/key/generate")) return json(200, { key: "sk-user-virtual" });
      if (url.endsWith("/chat/completions")) return json(200, { choices: [{ message: { content: '```json\n{"correct": true, "score": 0.9, "feedback": "Good"}\n```' } }] });
      if (url.endsWith("/embeddings")) return json(200, { data: body.input.map((_: string, i: number) => ({ index: i, embedding: new Array(1024).fill(i) })) });
      return json(404, {});
    },
  });
});
afterAll(async () => { await t?.close(); });

describe("edu migrations", () => {
  it("enterprise 0010–0021 and edu 0040–0049 apply on boot with pgvector when available", async () => {
    const tables = (await t.ctx.db.execute<{ table_name: string }>(sql`select table_name from information_schema.tables where table_schema = 'public'`)).map((r) => r.table_name);
    for (const n of ["study_sets", "study_sources", "study_chunks", "notes", "decks", "cards", "card_states", "review_log", "quizzes", "quiz_attempts", "study_plans", "mastery", "streaks",
      "classes", "class_members", "guardian_links", "class_materials", "assignments", "rubric_items", "submissions", "question_grades", "regrade_requests", "grading_jobs",
      "blobs", "capture_sessions", "capture_items", "lms_links", "lms_sync_runs", "edu_events", "lms_roster", "edu_student_flags",
      "orgs", "memberships", "spaces", "documents", "chunks"]) expect(tables).toContain(n);
    const emb = await t.ctx.db.execute(sql`select 1 from information_schema.columns where table_name = 'study_chunks' and column_name = 'embedding'`);
    const ext = await t.ctx.db.execute(sql`select 1 from pg_available_extensions where name = 'vector'`);
    expect(emb.length).toBe(ext.length); // column exists exactly when the server has pgvector
    const m = await t.ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    // Every migration in the journal ran (the count is read from the journal so each new migration doesn't break this test).
    const journal = JSON.parse(readFileSync(fileURLToPath(new URL("../drizzle/meta/_journal.json", import.meta.url)), "utf8")) as { entries: unknown[] };
    expect(m[0]!.n).toBe(journal.entries.length);
    // 0045_edu_org_links: classes/study_sets/guardian_links/class_materials reference enterprise tables.
    const fks = (await t.ctx.db.execute<{ conname: string }>(sql`select conname from pg_constraint where contype = 'f' and conname in
      ('classes_org_id_orgs_id_fk', 'classes_space_id_spaces_id_fk', 'classes_group_id_groups_id_fk', 'study_sets_org_id_orgs_id_fk',
       'guardian_links_org_id_orgs_id_fk', 'class_materials_document_id_documents_id_fk', 'class_materials_source_id_sources_id_fk')`)).map((r) => r.conname);
    expect(fks).toHaveLength(7);
    const anchors = await t.ctx.db.execute<{ column_default: string }>(sql`select column_default from information_schema.columns where table_name = 'question_grades' and column_name = 'item_anchors'`);
    expect(anchors[0]!.column_default).toContain("'[]'");
  });
});

describe("LiteLLM clients", () => {
  it("chat uses the user's virtual key, image parts and JSON mode", async () => {
    const u = await signup(t);
    const chat = new LiteLlmChat(t.ctx);
    const out = await chat.chat(u.auth.user.id, { model: "gemini-4-neon", json: true, messages: [{ role: "user", content: [{ type: "text", text: "grade" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAA" } }] }] });
    expect(out).toContain('"correct": true');
    const call = seen.filter((s) => s.url.endsWith("/chat/completions")).at(-1)!;
    expect(call.auth).toBe("Bearer sk-user-virtual");
    expect(call.body).toMatchObject({ model: "gemini-4-neon", response_format: { type: "json_object" }, temperature: 0 });
    expect(call.body.messages[0].content[1]).toEqual({ type: "image_url", image_url: { url: "data:image/jpeg;base64,AAA" } });
    expect(call.body.thinking).toBeUndefined();   // the model's own default unless a caller turns it off
  });

  it("thinking off is sent as Anthropic's disabled thinking (QA-OTHER-4)", async () => {
    const u = await signup(t);
    await new LiteLlmChat(t.ctx).chat(u.auth.user.id, { model: "gemini-3.8-flash", json: true, thinking: "off", maxTokens: 200, messages: [{ role: "user", content: "x" }] });
    const call = seen.filter((s) => s.url.endsWith("/chat/completions")).at(-1)!;
    expect(call.body).toMatchObject({ model: "gemini-3.8-flash", max_tokens: 200, thinking: { type: "disabled" } });
  });

  it("thinking off is dropped for a model that refuses disabled thinking (an env swap to Sonnet / Opus)", async () => {
    const u = await signup(t);
    await new LiteLlmChat(t.ctx).chat(u.auth.user.id, { model: "gemini-4-carbon", json: true, thinking: "off", maxTokens: 200, messages: [{ role: "user", content: "x" }] });
    const call = seen.filter((s) => s.url.endsWith("/chat/completions")).at(-1)!;
    expect(call.body.model).toBe("gemini-4-carbon");
    expect(call.body.thinking).toBeUndefined();
  });

  it("judge parses fenced JSON, scales score, and caches by normalized answer", async () => {
    const u = await signup(t);
    const judge = new LlmJudge(t.ctx, new LiteLlmChat(t.ctx));
    const q = { id: `q-${Math.random().toString(36).slice(2)}`, kind: "short" as const, prompt_md: "Why?", points: 2, expected_md: "Because", rubric_md: "" };
    const before = seen.filter((s) => s.url.endsWith("/chat/completions")).length;
    expect(await judge.judge(u.auth.user.id, q, "Because  it is.")).toEqual({ correct: true, score: 0.9, feedback: "Good" });
    expect(await judge.judge(u.auth.user.id, q, "because it is")).toEqual({ correct: true, score: 0.9, feedback: "Good" });
    expect(seen.filter((s) => s.url.endsWith("/chat/completions")).length - before).toBe(1);
    const last = seen.filter((s) => s.url.endsWith("/chat/completions")).at(-1)!;
    expect(last.body.model).toBe("gemini-3.8-flash");
    expect(last.body.thinking).toEqual({ type: "disabled" });   // the 600 tokens are for the verdict, not for thinking
  });

  it("embeddings request 1024 dims and keep input order", async () => {
    const u = await signup(t);
    const e = new LiteLlmEmbedder(t.ctx, "titan-embed-v2");
    const v = await e.embed(u.auth.user.id, ["a", "b"]);
    expect(v.map((x) => x[0])).toEqual([0, 1]);
    expect(seen.filter((s) => s.url.endsWith("/embeddings")).at(-1)!.body).toMatchObject({ model: "titan-embed-v2", dimensions: 1024 });
  });
});
