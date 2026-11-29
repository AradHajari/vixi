// POST /v1/assist/text: a short title or commit message from the plan's Fast model, billed to the signed-in
// user's own model key (their plan budget). Used by the node (hermes_node coders.registry.cheap_text) so no client ever
// holds a provider key. Auth: the user or computer token.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { parse } from "../lib/validate";
import { LiteLlmChat } from "../services/edu/llm";
import { modelGrant } from "../services/plan";
import { backgroundModel, planModelTiers } from "@hermes/protocol";

export const ASSIST_MODEL = "gemini-3.8-flash";
/** The plan's Fast model: neon at low thinking on the top plan (backgroundModel) (owner 2026-11-25), flash elsewhere (ASSIST_MODEL when none). */
async function assistModel(ctx: Ctx, userId: string): Promise<string> {
  const g = await modelGrant(ctx.db, userId, ctx.clock.now());
  const fast = planModelTiers(g.models).fast;
  return fast ? backgroundModel(fast) : ASSIST_MODEL;
}
const Body = z.object({ kind: z.enum(["title", "commit", "followup"]), text: z.string().max(12_000) });

export function assistTextRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  app.post("/v1/assist/text", { preHandler: hooks.requireUser }, async (req, reply) => {
    const b = parse(Body, req.body);
    const ask = (b.kind === "commit"
      ? "Write a git commit message: one imperative line under 72 characters, no quotes, no prefix. Output only the line.\n\nDiff:\n"
      : b.kind === "followup"
        ? "Suggest the single most likely short next prompt the user would type to continue this conversation. Write it in the user's voice and language, under 12 words, no quotes, no bullet, no trailing period unless it is a question. Output only that prompt.\n\nConversation:\n"
        : "Write a 3 to 6 word title for this request. Output only the title, no quotes.\n\nRequest:\n") + b.text.slice(0, 6000);
    const model = await assistModel(ctx, userAuth(req).user.id);
    const out = await new LiteLlmChat(ctx).chat(userAuth(req).user.id, {
      model, messages: [{ role: "user", content: ask }], maxTokens: 512, timeoutMs: 30_000, feature: "assist",
    });
    const line = out.trim().split("\n")[0]?.trim().replace(/^"+|"+$/g, "").trim() ?? "";
    reply.header("cache-control", "no-store");
    const maxLen = b.kind === "followup" ? 120 : b.kind === "commit" ? 100 : 60;
    return { text: line.slice(0, maxLen), model };
  });
}
