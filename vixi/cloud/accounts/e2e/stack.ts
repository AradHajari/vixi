import { execFileSync } from "node:child_process";

/** Helpers that look at the running local stack through the Docker CLI. */

const COMPOSE_PROJECT = process.env.E2E_COMPOSE_PROJECT ?? "vixi";

function docker(args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

interface MailLine {
  msg?: string;
  mail?: { to: string; subject: string; text: string };
}

/** The newest mail to `to` from the console mailer (accounts-web log), waiting for it to arrive. */
export async function waitForMail(to: string, subject: RegExp, timeoutMs = 30_000): Promise<{ subject: string; text: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const out = docker(["logs", `${COMPOSE_PROJECT}-accounts-web-1`]);
    const mails = out
      .split("\n")
      .filter((l) => l.startsWith("{") && l.includes("console mailer"))
      .map((l) => JSON.parse(l) as MailLine)
      .filter((m) => m.mail?.to === to && subject.test(m.mail.subject));
    const last = mails.at(-1)?.mail;
    if (last) return last;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no mail to ${to} matching ${subject}`);
}

export function firstUrl(text: string): string {
  const m = /https?:\/\/\S+/.exec(text);
  if (!m) throw new Error("no URL in mail");
  return m[0].replace(/[).,]+$/, "");
}

export interface AgentContainer {
  name: string;
  state: string;
}

/** The agent container for a slug (managed by the provisioner). */
export function agentContainer(slug: string): AgentContainer | null {
  const out = docker(["ps", "-a", "--filter", `label=vixi.slug=${slug}`, "--format", "{{.Names}}\t{{.State}}"]).trim();
  if (!out) return null;
  const [name = "", state = ""] = out.split("\n")[0]?.split("\t") ?? [];
  return { name, state };
}

export function inspectAgent(name: string): {
  ports: Record<string, unknown>;
  memory: number;
  networks: string[];
  capDrop: string[] | null;
} {
  const raw = JSON.parse(docker(["inspect", name])) as {
    NetworkSettings: { Ports: Record<string, unknown> | null; Networks: Record<string, unknown> };
    HostConfig: { Memory: number; CapDrop: string[] | null; PortBindings: Record<string, unknown> | null };
  }[];
  const c = raw[0];
  if (!c) throw new Error(`no container ${name}`);
  return {
    ports: c.HostConfig.PortBindings ?? {},
    memory: c.HostConfig.Memory,
    networks: Object.keys(c.NetworkSettings.Networks),
    capDrop: c.HostConfig.CapDrop,
  };
}

/** Run a command inside an agent container (for the network isolation check). */
export function execIn(name: string, cmd: string[]): { ok: boolean; out: string } {
  try {
    return { ok: true, out: docker(["exec", name, ...cmd]) };
  } catch (err) {
    return { ok: false, out: String((err as { stderr?: unknown }).stderr ?? err) };
  }
}

export async function waitFor<T>(what: string, fn: () => T | null | undefined | false, timeoutMs: number, everyMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}
