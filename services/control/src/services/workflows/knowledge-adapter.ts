// The workflow engine's KnowledgeService on top of services/knowledge (E1): two-key search and cited answers as the
// workflow's principal (its teammate, else its owner). answer() already prefers verified answers and files a gap for
// low-confidence questions; openGap() upserts the gap and assigns it to the Space owner the engine picked.
import { ANSWER_CHANNELS, type AnswerChannel } from "@hermes/protocol";
import { eq, inArray, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { documents, gaps, orgs } from "../../db/schema";
import { requirePrincipal, type Principal } from "../knowledge/acl";
import { answer } from "../knowledge/answer";
import { upsertGap } from "../knowledge/curation";
import { search } from "../knowledge/search";
import type { KnowledgeService } from "./deps";

const channelOf = (c?: string): AnswerChannel => ((ANSWER_CHANNELS as readonly string[]).includes(c ?? "") ? (c as AnswerChannel) : "agent");

async function principals(ctx: Ctx, orgId: string, userId: string, onBehalfOf?: string | null): Promise<Principal[]> {
  const me = await requirePrincipal(ctx.db, userId, orgId);
  if (!onBehalfOf || onBehalfOf === userId) return [me];
  return [me, await requirePrincipal(ctx.db, onBehalfOf, orgId)];
}

export function realKnowledge(ctx: Ctx): KnowledgeService {
  return {
    async answer(q) {
      const ps = await principals(ctx, q.orgId, q.userId, q.onBehalfOf);
      const [o] = await ctx.db.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, q.orgId));
      const r = await answer(ctx, {
        principals: ps, question: q.question, spaceIds: q.spaceIds, channel: channelOf(q.channel), actor: `workflow:${q.userId}`,
        onBehalfOf: q.onBehalfOf ?? null, orgName: o?.name ?? "your company",
      });
      // The Space of each cited document (gap routing uses it).
      const docIds = [...new Set(r.citations.map((c) => c.documentId))];
      const rows = docIds.length ? await ctx.db.select({ id: documents.id, spaceId: documents.spaceId }).from(documents).where(inArray(documents.id, docIds)) : [];
      const space = new Map(rows.map((d) => [d.id, d.spaceId]));
      const citations = r.citations.map((c) => ({ n: c.n, title: c.title, url: c.url, documentId: c.documentId, spaceId: space.get(c.documentId) ?? null }));
      return {
        answer_md: r.answer_md, citations, confidence: r.confidence, verifiedAnswerId: r.verifiedAnswerId ?? null, gapId: r.gapId ?? null,
        restrictedHints: r.restrictedHints.filter((h) => h.ownerId).map((h) => ({ ownerName: h.ownerName ?? "", ownerId: h.ownerId!, documentId: h.documentId })),
        spaceId: citations.find((c) => c.spaceId)?.spaceId ?? null,
      };
    },
    async search(q) {
      const ps = await principals(ctx, q.orgId, q.userId, q.onBehalfOf);
      return search(ctx, { principals: ps, query: q.query, spaceIds: q.spaceIds, limit: q.limit, channel: "agent", actor: `workflow:${q.userId}`, onBehalfOf: q.onBehalfOf ?? null });
    },
    async openGap(g) {
      // The answer service already filed a gap for a low-confidence question: assign that one.
      const id = g.gapId ?? await upsertGap(ctx, await requirePrincipal(ctx.db, g.askedBy, g.orgId), g.question, g.spaceId);
      if (g.assignee) await ctx.db.update(gaps).set({ assignee: g.assignee }).where(sql`${gaps.id} = ${id} and ${gaps.assignee} is null`);
      return { id };
    },
  };
}
