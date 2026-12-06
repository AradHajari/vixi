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

/** An agent's address on the vixi-agents network. */
export function agentIp(name: string): string {
  return docker(["inspect", "-f", '{{(index .NetworkSettings.Networks "vixi-agents").IPAddress}}', name]).trim();
}

const PY = "/opt/hermes/.venv/bin/python3";

/** Whether a TCP connection from inside `container` to host:port succeeds within 3 s. */
export function tcpOpen(container: string, host: string, port: number): boolean {
  const code = `import socket; socket.create_connection((${JSON.stringify(host)}, ${port}), timeout=3).close()`;
  return execIn(container, [PY, "-c", code]).ok;
}

/** Whether the edge (the Traefik container) can open an HTTP connection to ip:port. */
export function edgeCanReach(ip: string, port: number): boolean {
  const r = execIn(`${COMPOSE_PROJECT}-traefik-1`, ["sh", "-c", `wget -q -T 3 -O /dev/null http://${ip}:${port}/ 2>&1; echo rc=$?`]);
  // Any HTTP answer (even 401/404) proves the connection; only a timeout or refusal fails.
  return r.ok && !/timed out|refused|unreachable|rc=4\b/i.test(r.out);
}

/** A chat completion from inside an agent, with its own virtual key and default model. */
export function modelReply(container: string): string {
  const code = [
    "import os, json, urllib.request",
    "r = urllib.request.Request(os.environ['VIXI_MODEL_BASE_URL'] + '/chat/completions',",
    "  data=json.dumps({'model': os.environ['VIXI_DEFAULT_MODEL'], 'messages': [{'role': 'user', 'content': 'hi'}]}).encode(),",
    "  headers={'Authorization': 'Bearer ' + os.environ['VIXI_MODEL_API_KEY'], 'Content-Type': 'application/json'})",
    "print(json.load(urllib.request.urlopen(r, timeout=30))['choices'][0]['message']['content'])",
  ].join("\n");
  const r = execIn(container, [PY, "-c", code]);
  if (!r.ok) throw new Error(`model call failed: ${r.out}`);
  return r.out.trim();
}

const HOST_LISTENER = "vixi-e2e-host-listener";

/** A TCP listener in the host's network namespace, on every address (0.0.0.0:port). */
export function startHostListener(port: number): void {
  stopHostListener();
  docker(["run", "-d", "--rm", "--name", HOST_LISTENER, "--network", "host", "busybox:1.37", "httpd", "-f", "-p", String(port)]);
}

export function stopHostListener(): void {
  try {
    docker(["rm", "-f", HOST_LISTENER]);
  } catch {
    // not running
  }
}

/** The gateway (the host's own address) of a Docker network. */
export function networkGateway(network: string): string {
  return docker(["network", "inspect", "-f", "{{(index .IPAM.Config 0).Gateway}}", network]).trim();
}

/** Whether a throwaway container on `network` can open ip:port (a control outside the agents bridge). */
export function canConnectFrom(network: string, ip: string, port: number): boolean {
  try {
    docker(["run", "--rm", "--network", network, "busybox:1.37", "nc", "-z", "-w", "3", ip, String(port)]);
    return true;
  } catch {
    return false;
  }
}

/** Whether a name resolves inside an agent (Docker's embedded DNS, then upstream). */
export function resolves(container: string, name: string): boolean {
  return execIn(container, [PY, "-c", `import socket; socket.getaddrinfo(${JSON.stringify(name)}, 443)`]).ok;
}
