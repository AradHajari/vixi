// A forked chat ("Fork chat from here" under an answer) joins the workspace and the project of the chat it came from, in the
// same transaction that first stores its row, so the sidebar never shows it ungrouped. The sidecar names the parent on the
// fork's first report (`forkOf`); the app calls the same function through PUT /v1/sessions/:id/inherit as a safety net.
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../context";
import { projectChats, workspaceSessions } from "../db/schema";
import { setSessionProject } from "./projects";
import { setSessionWorkspace } from "./workspaces";

/**
 * Copies the parent's workspace membership and project link to `child`, only where the child has none yet (a placement the
 * person made since wins). A project chat in a git worktree: the fork joins the same project and repo as a SHARED chat; the app
 * then gives it its own worktree exactly like a new chat in that project (two chats never share one worktree).
 * Returns what the parent had, so the caller can finish the worktree step.
 */
export async function inheritFork(ctx: Ctx, userId: string, child: string, parent: string) {
  if (child === parent) return { workspaceId: null, project: null };
  const [pw] = await ctx.db.select().from(workspaceSessions).where(and(eq(workspaceSessions.userId, userId), eq(workspaceSessions.sessionId, parent)));
  const [cw] = pw ? await ctx.db.select().from(workspaceSessions).where(and(eq(workspaceSessions.userId, userId), eq(workspaceSessions.sessionId, child))) : [];
  if (pw && !cw) await setSessionWorkspace(ctx, userId, child, pw.workspaceId, pw.addedBy);
  const [pc] = await ctx.db.select().from(projectChats).where(and(eq(projectChats.userId, userId), eq(projectChats.sessionId, parent)));
  const [cc] = pc ? await ctx.db.select().from(projectChats).where(and(eq(projectChats.userId, userId), eq(projectChats.sessionId, child))) : [];
  if (pc && !cc) await setSessionProject(ctx, userId, child, { projectId: pc.projectId, ...(pc.repoId ? { repoId: pc.repoId } : {}), mode: pc.mode === "worktree" ? "shared" : pc.mode });
  return {
    workspaceId: pw?.workspaceId ?? null,
    project: pc ? { projectId: pc.projectId, repoId: pc.repoId, parentMode: pc.mode } : null,
  };
}
