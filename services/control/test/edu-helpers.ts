// Education test fixtures: fake models, an app with them, request helpers and generated images.
import sharp from "sharp";
import type { ChatModel, ChatRequest, Embedder, Judge, JudgeResult } from "../src/services/edu/llm";
import { signAccess } from "../src/lib/auth";
import { type FakeFetch, makeApp, MutableClock, signup, type TestApp } from "./helpers";

export class FakeChat implements ChatModel {
  calls: { userId: string; req: ChatRequest }[] = [];
  constructor(public handler: (req: ChatRequest, userId: string) => string | Promise<string> = () => "{}") {}
  async chat(userId: string, req: ChatRequest) { this.calls.push({ userId, req }); return this.handler(req, userId); }
}
export class FakeJudge implements Judge {
  calls = 0;
  async judge(_u: string, _q: unknown, response: string): Promise<JudgeResult> {
    this.calls++;
    const ok = /photosynthesis|chlorophyll/i.test(response);
    return { correct: ok, score: ok ? 1 : 0.25, feedback: ok ? "Good." : "Mention chlorophyll." };
  }
}
/** Deterministic 1024-d bag-of-letters embedding (similar texts → similar vectors). */
export class FakeEmbedder implements Embedder {
  readonly dims = 1024;
  calls = 0;
  async embed(_u: string, texts: string[]) {
    this.calls++;
    return texts.map((t) => {
      const v = new Array<number>(1024).fill(0);
      for (const w of t.toLowerCase().split(/\W+/).filter(Boolean)) {
        let h = 0;
        for (const c of w) h = (h * 31 + c.charCodeAt(0)) % 1024;
        v[h]! += 1;
      }
      const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1;
      return v.map((x) => x / n);
    });
  }
}

export interface EduTestApp extends TestApp { chat: FakeChat; judge: FakeJudge; embedder: FakeEmbedder | null }
export async function makeEduApp(o: { chat?: FakeChat; embedder?: FakeEmbedder | null; grader?: boolean; clock?: MutableClock; env?: Record<string, string>; fetch?: FakeFetch } = {}): Promise<EduTestApp> {
  const chat = o.chat ?? new FakeChat();
  const judge = new FakeJudge();
  const embedder = o.embedder === undefined ? null : o.embedder;
  // Test users are Free: grading's plan gate (EDU_GRADING_MIN_PLAN, default plus) is off here except in
  // edu-grading-plan.test.ts, which tests it.
  const t = await makeApp({ clock: o.clock, env: { EDU_GRADING_MIN_PLAN: "free", ...o.env }, fetch: o.fetch, edu: { chat, judge, embedder }, eduGrader: o.grader ?? false });
  return Object.assign(t, { chat, judge, embedder });
}

export type User = Awaited<ReturnType<typeof signup>>;
export async function call(t: TestApp, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, user?: { headers: Record<string, string> } | Record<string, string>, payload?: unknown) {
  const headers = user ? ("headers" in user ? (user.headers as Record<string, string>) : (user as Record<string, string>)) : {};
  const res = await t.app.inject({ method, url, headers, ...(payload !== undefined ? { payload: payload as object } : {}) });
  let body: unknown = null;
  try { body = res.json(); } catch { body = res.body; }
  return { status: res.statusCode, body: body as any, res };
}
export async function upload(t: TestApp, url: string, headers: Record<string, string>, buf: Buffer, contentType = "image/jpeg") {
  const res = await t.app.inject({ method: "POST", url, headers: { ...headers, "content-type": contentType }, payload: buf });
  let body: any = null;
  try { body = res.json(); } catch { body = res.body; }
  return { status: res.statusCode, body };
}

/** A JPEG (w×h) with an EXIF block (orientation 6 = rotate 90° CW, plus a GPS-like note). */
export async function jpegWithExif(w = 400, h = 200, orientation = 6): Promise<Buffer> {
  return sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 30, b: 30 } } })
    .jpeg().withMetadata({ orientation, exif: { IFD0: { Make: "TestCam", Copyright: "secret-gps-51.5N" } } }).toBuffer();
}
export const png = (w = 50, h = 50) => sharp({ create: { width: w, height: h, channels: 3, background: "#3366ff" } }).png().toBuffer();
export const until = async (pred: () => Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await pred()) return; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error("timed out");
};

/** A fresh access token at the app's current (possibly advanced) clock. */
export async function fresh(t: TestApp, u: User, extra: Record<string, string> = {}) {
  return { headers: { authorization: `Bearer ${await signAccess(t.env, u.auth.user.id, u.auth.device.id, t.clock.now())}`, ...extra } };
}
