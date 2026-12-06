import { eq, sql } from "drizzle-orm";
import type { Logger } from "pino";
import type { Db } from "@/db";
import { orgSettings, teamSkill } from "@/db/schema/app";
import { organization } from "@/db/schema/auth";
import { skillFiles } from "@/lib/team-skills";
import type { ContainerRuntime } from "./docker";
import { LABEL, TEAM_MOUNT } from "./spec";

/**
 * An organization's team skills live in one Docker volume, written only here and mounted
 * read-only into every member's agent at TEAM_MOUNT. Files are replaced one at a time
 * (write, then rename) and removed skills are deleted, so a running agent never reads a half
 * written skill, and the directory path stays the same (upstream caches resolved skill dirs).
 */

export const TEAM_SKILLS_DIR = `${TEAM_MOUNT}/skills`;

export function teamVolumeName(orgId: string): string {
  return `vixi-org-${orgId.toLowerCase().replace(/[^a-z0-9]/g, "")}-skills`;
}

/** Runs as root in a throwaway container with the volume at /team and the new set at /payload. */
const WRITE_SCRIPT = [
  "set -eu",
  "mkdir -p /team/skills /payload/skills",
  "cd /payload/skills",
  'for d in */; do [ -d "$d" ] || continue; d=${d%/}; mkdir -p "/team/skills/$d";',
  '  cp "$d/SKILL.md" "/team/skills/$d/.SKILL.md.new"; mv -f "/team/skills/$d/.SKILL.md.new" "/team/skills/$d/SKILL.md"; done',
  "cd /team/skills",
  'for d in */; do [ -d "$d" ] || continue; d=${d%/}; [ -d "/payload/skills/$d" ] || rm -rf "/team/skills/$d"; done',
  "chown -R 0:0 /team && chmod -R u=rwX,go=rX /team",
].join("\n");

export interface TeamSkillsDeps {
  db: Db;
  runtime: ContainerRuntime;
  image: string;
  log: Logger;
}

/**
 * Bring the organization's volume up to its current team skills revision. Serialized per
 * organization (advisory lock), idempotent, and a no-op when already current. A deleted
 * organization's volume is removed (retried while a member's agent still mounts it).
 */
export async function writeTeamSkills(orgId: string, deps: TeamSkillsDeps): Promise<"written" | "current" | "removed"> {
  const { db, runtime, log } = deps;
  const volume = teamVolumeName(orgId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`team-skills:${orgId}`}))`);
    const org = (await tx.select({ name: organization.name }).from(organization).where(eq(organization.id, orgId)).limit(1))[0];
    if (!org) {
      await runtime.removeVolume(volume);
      log.info({ orgId, volume }, "team skills: organization gone, volume removed");
      return "removed" as const;
    }
    const settings = (await tx.select().from(orgSettings).where(eq(orgSettings.orgId, orgId)).limit(1))[0];
    const revision = settings?.knowledgeRevision ?? 0;
    if (settings && settings.knowledgeAppliedRevision >= revision) return "current" as const;
    const skills = await tx.select().from(teamSkill).where(eq(teamSkill.orgId, orgId));
    await runtime.ensureVolume(volume, { [LABEL.managed]: "true", "vixi.org-id": orgId, "vixi.role": "team-skills" });
    const result = await runtime.runOnce({
      image: deps.image,
      entrypoint: ["/bin/sh", "-c"],
      cmd: [WRITE_SCRIPT],
      user: "0:0",
      env: {},
      binds: [`${volume}:/team`],
      network: "none",
      labels: { "vixi.role": "team-skills-writer" },
      files: skillFiles(skills, org.name),
    });
    if (result.exitCode !== 0) throw new Error(`team skills write failed (${result.exitCode}): ${result.output.slice(-500)}`);
    await tx
      .insert(orgSettings)
      .values({ orgId, knowledgeAppliedRevision: revision })
      .onConflictDoUpdate({ target: orgSettings.orgId, set: { knowledgeAppliedRevision: revision } });
    log.info({ orgId, volume, skills: skills.length, revision }, "team skills: volume written");
    return "written" as const;
  });
}
