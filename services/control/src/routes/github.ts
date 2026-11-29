// /v1/github/*  and /v1/usage/meters. See services/github.ts and docs/factory/GITHUB-AND-USAGE.md.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { parse } from "../lib/validate";
import * as G from "../services/github";
import { setCloneProvider } from "../services/projects";
import { codingMeterForVixi } from "../services/coding-usage";

const Repo = z.object({ owner: z.string(), repo: z.string() });
const PrId = Repo.extend({ n: z.coerce.number().int().positive() });
const State = z.object({ state: z.enum(["open", "closed", "all"]).default("open") });

export function githubRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const me = { preHandler: hooks.requireUser, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } };
  const tok = (req: { auth?: { user: { id: string } } | null }) => G.githubToken(ctx, userAuth(req).user.id);
  setCloneProvider((c, userId, r) => G.githubCloneCredential(c, userId, r));   // import-from-GitHub clones with the person's connection
  const base = "/v1/github";

  app.get(`${base}/status`, me, async (req) => { try { await tok(req); return { connected: true }; } catch { return { connected: false }; } });
  app.get(`${base}/repos`, me, async (req) => { const q = parse(z.object({ q: z.string().max(100).optional(), page: z.coerce.number().int().min(1).max(20).default(1) }), req.query); return { repos: await G.listRepos(await tok(req), q.q, q.page) }; });
  app.post(`${base}/repos`, me, async (req) => ({ repo: await G.createRepo(await tok(req), parse(z.object({ name: z.string().regex(/^[\w.-]{1,100}$/), private: z.boolean().optional(), description: z.string().max(350).optional() }), req.body)) }));
  app.get(`${base}/repos/:owner/:repo/branches`, me, async (req) => { const p = parse(Repo, req.params); return { branches: await G.listBranches(await tok(req), p.owner, p.repo) }; });
  app.post(`${base}/repos/:owner/:repo/branches`, me, async (req) => { const p = parse(Repo, req.params); const b = parse(z.object({ name: z.string().min(1).max(200), from: z.string().min(1).max(200) }), req.body); return G.createBranch(await tok(req), p.owner, p.repo, b.name, b.from); });
  app.get(`${base}/repos/:owner/:repo/pulls`, me, async (req) => { const p = parse(Repo, req.params); return { pulls: await G.listPrs(await tok(req), p.owner, p.repo, parse(State, req.query).state) }; });
  app.post(`${base}/repos/:owner/:repo/pulls`, me, async (req) => { const p = parse(Repo, req.params); const b = parse(z.object({ title: z.string().min(1).max(256), head: z.string().min(1), base: z.string().min(1), body: z.string().max(65000).optional(), draft: z.boolean().optional() }), req.body); return { pull: await G.createPr(await tok(req), p.owner, p.repo, b) }; });
  app.get(`${base}/repos/:owner/:repo/pulls/:n`, me, async (req) => { const p = parse(PrId, req.params); return { pull: await G.getPr(await tok(req), p.owner, p.repo, p.n) }; });
  app.post(`${base}/repos/:owner/:repo/pulls/:n/merge`, me, async (req) => { const p = parse(PrId, req.params); const b = parse(z.object({ method: z.enum(["merge", "squash", "rebase"]).default("squash") }), req.body); return G.mergePr(await tok(req), p.owner, p.repo, p.n, b.method); });
  app.get(`${base}/repos/:owner/:repo/pulls/:n/comments`, me, async (req) => { const p = parse(PrId, req.params); return G.prComments(await tok(req), p.owner, p.repo, p.n); });
  app.post(`${base}/repos/:owner/:repo/pulls/:n/comments`, me, async (req) => { const p = parse(PrId, req.params); return G.addPrComment(await tok(req), p.owner, p.repo, p.n, parse(z.object({ body: z.string().min(1).max(65000) }), req.body).body); });
  app.get(`${base}/repos/:owner/:repo/issues`, me, async (req) => { const p = parse(Repo, req.params); return { issues: await G.listIssues(await tok(req), p.owner, p.repo, parse(State, req.query).state) }; });
  app.post(`${base}/repos/:owner/:repo/issues`, me, async (req) => { const p = parse(Repo, req.params); return G.createIssue(await tok(req), p.owner, p.repo, parse(z.object({ title: z.string().min(1).max(256), body: z.string().max(65000).optional() }), req.body)); });
  app.get(`${base}/repos/:owner/:repo/ci`, me, async (req) => { const p = parse(Repo, req.params); return G.ciStatus(await tok(req), p.owner, p.repo, parse(z.object({ ref: z.string().min(1).max(200) }), req.query).ref); });
  /** A one-shot https credential for the person's computer to push or clone (never stored there beyond the command). */
  app.post(`${base}/git-credential`, me, async (req, reply) => {
    const b = parse(z.object({ url: z.string().max(300) }), req.body);
    reply.header("cache-control", "no-store");
    return G.githubCloneCredential(ctx, userAuth(req).user.id, b);
  });

  // The Vixi plan's meter, in the same compact shape the node returns for each coding agent (docs/factory/USAGE-METERS.md).
  app.get("/v1/usage/meters", me, async (req, reply) => { reply.header("cache-control", "no-store"); return { meters: [await codingMeterForVixi(ctx, userAuth(req).user.id)] }; });
}
