import { z } from "zod";

/**
 * Team skills are upstream skills: one `SKILL.md` (YAML front matter `name` and `description`,
 * then Markdown) per directory. The provisioner writes them to the organization's shared volume,
 * which every member's agent mounts read-only and lists in `skills.external_dirs`, so the agent
 * finds, lists and loads them exactly like its own skills. No new retrieval system.
 */

export const MAX_SKILLS = 200;
export const MAX_BODY = 64 * 1024;

export const SkillInput = z.object({
  name: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "use lowercase letters, digits and single dashes"),
  description: z
    .string()
    .trim()
    .min(10, "say in a sentence when the agent should use it")
    .max(300)
    .refine((d) => !/[\r\n]/.test(d), "one line"),
  body: z.string().max(MAX_BODY, "keep a skill under 64 KB").refine((b) => b.trim().length > 0, "write the skill"),
});
export type SkillInput = z.infer<typeof SkillInput>;

/** YAML double-quoted scalar (JSON strings are valid YAML). */
function yamlString(s: string): string {
  return JSON.stringify(s);
}

export function renderSkill(skill: { name: string; description: string; body: string }, orgName: string): string {
  const body = skill.body.replace(/\r\n/g, "\n").trimEnd();
  return [
    "---",
    `name: ${skill.name}`,
    `description: ${yamlString(skill.description)}`,
    `author: ${yamlString(orgName)}`,
    "metadata:",
    "  vixi:",
    "    team: true",
    "---",
    "",
    body,
    "",
  ].join("\n");
}

/** The files of a team skills set, relative to the volume root. */
export function skillFiles(
  skills: readonly { name: string; description: string; body: string }[],
  orgName: string,
): { path: string; content: string }[] {
  return skills.map((s) => ({ path: `skills/${s.name}/SKILL.md`, content: renderSkill(s, orgName) }));
}
