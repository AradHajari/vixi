// Connector registry and token resolution. Tokens come from the org connection (vault item owned by the org's system
// agent user) or from the source creator's own connection; never from the instance.
import { and, eq, isNotNull } from "drizzle-orm";
import type { Ctx } from "../../../context";
import { connections, orgConnections, orgDomains, sources, users, vaultItems } from "../../../db/schema";
import { freshOAuthValues } from "../../connections";
import { spaceAudience } from "../acl";
import { kdeps } from "../deps";
import { confluenceConnector } from "./confluence";
import { driveConnector } from "./drive";
import { githubConnector } from "./github";
import { jiraConnector } from "./jira";
import { linearConnector } from "./linear";
import { meetingConnector } from "./meeting";
import { notionConnector } from "./notion";
import { slackConnector } from "./slack";
import { type Connector, ConnectorError, type ConnectorEnv } from "./types";
import { uploadConnector } from "./upload";
import { webConnector } from "./web";

export const CONNECTORS: Record<string, (env: ConnectorEnv) => Connector> = {
  upload: uploadConnector, drive: driveConnector, slack: slackConnector, notion: notionConnector,
  github: githubConnector, confluence: confluenceConnector, jira: jiraConnector, linear: linearConnector, web: (env) => webConnector(env),
  meeting: meetingConnector,
};
export const hasConnector = (provider: string) => provider in CONNECTORS;

type SourceRow = typeof sources.$inferSelect;

const tokenOf = (v: Record<string, string>) => v.access_token ?? v.bot_token ?? v.token ?? v.api_key ?? v.key ?? null;

/** Resolves `org:<id>` / `user:<connectionId>` to a usable access token (refreshing OAuth tokens when needed). */
export async function sourceToken(ctx: Ctx, source: Pick<SourceRow, "id" | "orgId" | "provider" | "connectionRef" | "createdBy">): Promise<string> {
  const override = kdeps(ctx).token;
  if (override) return override(source);
  const ref = source.connectionRef ?? "";
  if (ref.startsWith("org:")) {
    const [c] = await ctx.db.select({ c: orgConnections, owner: vaultItems.userId }).from(orgConnections)
      .innerJoin(vaultItems, eq(vaultItems.id, orgConnections.vaultItemId))
      .innerJoin(users, eq(users.id, vaultItems.userId))
      .where(and(eq(orgConnections.id, ref.slice(4)), eq(orgConnections.orgId, source.orgId), eq(orgConnections.status, "active"),
        eq(users.kind, "agent"), eq(users.orgId, source.orgId)));
    if (!c?.c.vaultItemId) throw new ConnectorError("The workspace connection is missing or disabled");
    const item = await ctx.vault.get(c.owner, c.c.vaultItemId, { kinds: ["user", "system"] });
    const values = await freshOAuthValues(ctx, c.owner, c.c.vaultItemId, item);
    const t = tokenOf(values);
    if (!t) throw new ConnectorError("The workspace connection has no token");
    return t;
  }
  if (ref.startsWith("user:") && source.createdBy) {
    const [c] = await ctx.db.select().from(connections)
      .where(and(eq(connections.userId, source.createdBy), eq(connections.connectionId, ref.slice(5)), isNotNull(connections.vaultItemId)));
    if (!c?.vaultItemId || c.state === "not_connected") throw new ConnectorError("The connection is no longer connected");
    const item = await ctx.vault.get(source.createdBy, c.vaultItemId, { kinds: ["user"] });
    const values = await freshOAuthValues(ctx, source.createdBy, c.vaultItemId, item);
    const t = tokenOf(values);
    if (!t) throw new ConnectorError("The connection has no token");
    return t;
  }
  throw new ConnectorError("This source has no connection");
}

export async function connectorFor(ctx: Ctx, source: SourceRow): Promise<Connector> {
  const deps = kdeps(ctx);
  const factory = deps.connectors?.[source.provider] ?? CONNECTORS[source.provider];
  if (!factory) throw new ConnectorError(`No connector for ${source.provider} yet`);
  return factory(await connectorEnv(ctx, source));
}

/** The environment a connector (or an exposure scanner) runs with: fetch, lazy token, config, verified org domains. */
export async function connectorEnv(ctx: Ctx, source: SourceRow): Promise<ConnectorEnv> {
  const deps = kdeps(ctx);
  const domains = await ctx.db.select({ d: orgDomains.domain }).from(orgDomains).where(and(eq(orgDomains.orgId, source.orgId), isNotNull(orgDomains.verifiedAt)));
  let token: Promise<string> | null = null;
  return {
    fetch: deps.connectorFetch ?? ctx.fetch,
    token: () => (token ??= sourceToken(ctx, source)),
    config: source.config ?? {},
    source: { id: source.id, orgId: source.orgId, spaceId: source.spaceId },
    orgDomains: domains.map((d) => d.d.toLowerCase()),
    blobs: deps.blobs,
    spaceAudience: () => spaceAudience(ctx.db, source.spaceId),
    now: () => ctx.clock.now(),
  };
}
