// Every code path that changes who is in an org must tell the running instance (orchestrator.refreshInstance), or the
// user's Work tools stay out of date until the 20 s poll. This guard fails when a file writes memberships / users.org_id
// without calling it, unless the file is listed here with the reason.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "../src");
const WRITES = /(insert|update|delete)\((memberships)\)|update\(users\)\.set\(\{[^}]*orgId/;

/** file -> why it needs no direct call (a caller does it, or no instance exists yet). */
const EXEMPT: Record<string, string> = {
  "lib/org.ts": "autoJoin and offboardMember call syncOrgBudget / refreshInstance; createAgentUser makes a user with no instance",
  "routes/orgs.ts": "create, invite accept, leave and role change call syncOrgBudget, which refreshes every active member",
  // Part of the hosted service only (public-exclude.txt).
  ...(existsSync(join(SRC, "closed")) ? {
  "routes/scim.ts": "joins call syncOrgBudget; deactivate and delete go through offboardMember",
  "services/sso/provision.ts": "provisionSso calls syncOrgBudget after joinOrg",
  } : {}),
  "services/invites.ts": "acceptInvite is called only by routes/orgs.ts, which then calls syncOrgBudget",
  "services/org-admin.ts": "org delete calls refreshInstance for every member",
  "services/agents.ts": "teammate create has no instance yet; retire sleeps the instance through cutOff",
  "services/edu/school.ts": "guardian link calls refreshInstance",
};

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
  });
}

describe("org membership writes refresh running instances", () => {
  const files = walk(SRC).map((p) => ({ rel: relative(SRC, p), text: readFileSync(p, "utf8") }));
  it("every file that writes memberships calls refreshInstance or is exempt with a reason", () => {
    const offenders = files.filter((f) => WRITES.test(f.text) && !f.text.includes("refreshInstance") && !EXEMPT[f.rel]).map((f) => f.rel);
    expect(offenders).toEqual([]);
  });
  it("the exempt list has no stale entries", () => {
    const stale = Object.keys(EXEMPT).filter((k) => !files.some((f) => f.rel === k && WRITES.test(f.text)));
    expect(stale).toEqual([]);
  });
  it("the shared paths do refresh", () => {
    const text = (r: string) => files.find((f) => f.rel === r)!.text;
    expect(text("lib/org.ts")).toContain("refreshInstance");
    expect(text("services/org-admin.ts")).toContain("refreshInstance");
    expect(text("services/edu/school.ts")).toContain("refreshInstance");
  });
});
