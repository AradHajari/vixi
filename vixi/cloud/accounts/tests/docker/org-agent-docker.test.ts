import Docker from "dockerode";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { teamSkill } from "@/db/schema/app";
import { agentPolicy } from "@/lib/org-policy";
import { teamSkillsChanged } from "@/lib/orgs";
import { DockerRuntime } from "@/provisioner/docker";
import { TEAM_MOUNT } from "@/provisioner/spec";
import { TEAM_SKILLS_DIR, teamVolumeName, writeTeamSkills } from "@/provisioner/team-skills";
import { installFakes, resetDb, signUpVerified } from "../integration/helpers";

/**
 * An organization's policy and team skills inside a real agent container: the provisioner writes
 * the team volume with the agent image, then the image's own start-up (s6 cont-init, including
 * 03-vixi-cloud) runs and upstream's config and skill loaders are asked what the member's agent sees.
 *
 * Needs the agent image built from this checkout (VIXI_AGENT_TEST_IMAGE, default vixi/agent:dev):
 *   docker build -f vixi/cloud/images/agent/Dockerfile -t vixi/agent:dev .
 */

const docker = new Docker();
const IMAGE = process.env.VIXI_AGENT_TEST_IMAGE ?? "vixi/agent:dev";
const log = pino({ level: "silent" });

let orgId: string;
let volume: string;

/** Run `code` with the agent's Python as the hermes user, after the image's full start-up. */
async function inAgent(env: Record<string, string>, binds: string[], code: string): Promise<{ exit: number; out: string }> {
  const container = await docker.createContainer({
    Image: IMAGE,
    Cmd: ["/opt/hermes/.venv/bin/python3", "-c", code],
    Env: Object.entries(env).map(([k, v]) => `${k}=${v}`),
    HostConfig: { Binds: binds, NetworkMode: "none" },
  });
  try {
    await container.start();
    const { StatusCode } = (await container.wait()) as { StatusCode: number };
    const logs = (await container.logs({ stdout: true, stderr: true })) as Buffer;
    return { exit: StatusCode, out: demux(logs) };
  } finally {
    await container.remove({ force: true }).catch(() => undefined);
  }
}

function demux(buf: Buffer): string {
  let out = "";
  for (let i = 0; i + 8 <= buf.length; ) {
    const len = buf.readUInt32BE(i + 4);
    out += buf.subarray(i + 8, i + 8 + len).toString("utf8");
    i += 8 + len;
  }
  return out;
}

const AGENT_ENV = {
  VIXI_PUBLIC_URL: "https://m1.agents.vixi.test",
  VIXI_MODELS: "claude-haiku-5-5",
  VIXI_DEFAULT_MODEL: "claude-haiku-5-5",
  VIXI_TRUSTED_PROXY_CIDR: "172.30.0.0/24",
  VIXI_MODEL_BASE_URL: "http://litellm:4000/v1",
  VIXI_MODEL_API_KEY: "sk-test",
};

const CHECK = `
import json, os, sys
sys.path.insert(0, "/opt/hermes")
from hermes_cli.config import load_config
from hermes_cli import managed_scope
from tools.skills_tool import find_all_skills
cfg = load_config()
def can_write(p):
    try:
        open(p, "a").close(); return True
    except OSError:
        return False
managed = "/etc/hermes/config.yaml"
print("RESULT " + json.dumps({
    "uid": os.getuid(),
    "approvals": cfg.get("approvals", {}).get("mode"),
    "disabled": sorted(cfg.get("agent", {}).get("disabled_toolsets") or []),
    "external": cfg.get("skills", {}).get("external_dirs"),
    "pinned": [k for k in ("approvals.mode", "agent.disabled_toolsets") if managed_scope.is_key_managed(k)],
    "skills": [s["name"] for s in find_all_skills()],
    "managed_exists": os.path.exists(managed),
    "write_managed": can_write(managed),
    "write_team": can_write("${TEAM_SKILLS_DIR}/expense-reports/SKILL.md"),
}))
`;

function result(out: string): Record<string, unknown> {
  const line = out.split("\n").find((l) => l.startsWith("RESULT "));
  if (!line) throw new Error(`no result; container output:\n${out.slice(-3000)}`);
  return JSON.parse(line.slice(7)) as Record<string, unknown>;
}

beforeAll(async () => {
  await docker.ping();
  await docker.getImage(IMAGE).inspect();
  await resetDb();
  const h = installFakes();
  const { browser } = await signUpVerified(h, "owner@acme.test");
  const res = await browser.fetch("/api/auth/organization/create", { json: { name: "Acme", slug: "acme" } });
  orgId = ((await res.json()) as { id: string }).id;
  volume = teamVolumeName(orgId);
  await getDb()
    .insert(teamSkill)
    .values({ orgId, name: "expense-reports", description: "How Acme files expense reports and who approves them.", body: "File them in Ramp. Finance approves." });
  await teamSkillsChanged(orgId);
});

afterAll(async () => {
  if (volume) await docker.getVolume(volume).remove({ force: true }).catch(() => undefined);
});

describe("organization policy in a real agent container", () => {
  it("writes the team volume, pins the policy over the member's config and lists the team skill", async () => {
    const runtime = new DockerRuntime(docker);
    expect(await writeTeamSkills(orgId, { db: getDb(), runtime, image: IMAGE, log })).toBe("written");

    const policy = agentPolicy("Acme", { allowedModels: [], approvalFloor: "manual", disabledToolsets: ["browser", "terminal"] }, TEAM_SKILLS_DIR);
    const member = await inAgent({ ...AGENT_ENV, VIXI_ORG_POLICY: JSON.stringify(policy) }, [`${volume}:${TEAM_MOUNT}:ro`], CHECK);
    expect(member.exit).toBe(0);
    expect(result(member.out)).toEqual({
      uid: expect.any(Number),
      approvals: "manual",
      disabled: ["browser", "terminal"],
      external: [TEAM_SKILLS_DIR],
      pinned: ["approvals.mode", "agent.disabled_toolsets"],
      skills: expect.arrayContaining(["expense-reports"]),
      managed_exists: true,
      write_managed: false,
      write_team: false,
    });
    expect(result(member.out).uid).not.toBe(0);

    // Outside an organization the same image leaves the agent's settings to its owner.
    const solo = await inAgent(AGENT_ENV, [], CHECK);
    expect(solo.exit).toBe(0);
    const r = result(solo.out);
    expect(r).toMatchObject({ disabled: [], pinned: [], managed_exists: false });
    expect(r.skills).not.toContain("expense-reports");
  }, 240_000);

  it("a deleted skill disappears from the volume", async () => {
    const runtime = new DockerRuntime(docker);
    await getDb().delete(teamSkill);
    await teamSkillsChanged(orgId);
    expect(await writeTeamSkills(orgId, { db: getDb(), runtime, image: IMAGE, log })).toBe("written");
    const ls = await inAgent({ ...AGENT_ENV, VIXI_ORG_POLICY: JSON.stringify(agentPolicy("Acme", { allowedModels: [], approvalFloor: "", disabledToolsets: [] }, TEAM_SKILLS_DIR)) }, [`${volume}:${TEAM_MOUNT}:ro`], `import os; print("RESULT " + __import__("json").dumps({"entries": sorted(os.listdir("${TEAM_SKILLS_DIR}"))}))`);
    expect(result(ls.out)).toEqual({ entries: [] });
  }, 240_000);
});
