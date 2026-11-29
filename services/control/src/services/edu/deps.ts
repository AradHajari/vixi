// Education services hung on Ctx (ctx.edu); blobs are the shared ctx.blobs (services/blobs.ts). Everything external is an interface so tests inject fakes.
import type { Env } from "../../env";
import type { Grader } from "./grader";
import type { LmsResolver } from "./lms";
import type { ChatModel, Embedder, Judge } from "./llm";
import type { PdfRenderer } from "./pdf";

export interface EduServices {
  /** Vision/chat model (grader, name OCR); billed to the acting user's LiteLLM virtual key. */
  chat: ChatModel;
  judge: Judge;
  /** null = no EDU_EMBED_MODEL: search uses Postgres full-text only. */
  embedder: Embedder | null;
  pdf: PdfRenderer;
  grader: Grader;
  lms: LmsResolver;
}

/** Overrides accepted by buildApp (tests). */
export interface EduOverrides { chat?: ChatModel; judge?: Judge; embedder?: Embedder | null; pdf?: PdfRenderer; lms?: LmsResolver }

export const appOrigin = (env: Env) => (env.APP_ORIGIN ?? env.HERMES_WEB_URL).replace(/\/$/, "");
