import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { getAuth } from "@/lib/auth";
import { setMailerForTests, type Mail, type Mailer } from "@/lib/email";
import { setJobSenderForTests, type SyncJob, type TeamSkillsJob } from "@/lib/jobs";
import type { KeySettings, ModelKeyAdmin } from "@/lib/litellm";
import { setModelKeyAdminForTests } from "@/lib/model-keys";
import type { ContainerRuntime, ManagedContainer, OneShot } from "@/provisioner/docker";
import { seedClients } from "@/provisioner/seed";
import { LABEL, type ContainerSpec } from "@/provisioner/spec";

export const BASE = process.env.VIXI_BASE_URL ?? "https://app.vixi.test";
export const AGENTS = process.env.VIXI_AGENTS_ORIGIN ?? "https://agents.vixi.test";

/** Empty every app table (keeps the migrated schema), then re-seed the OIDC clients. */
export async function resetDb(): Promise<void> {
  const db = getDb();
  const rows = await db.execute<{ tablename: string }>(sql`select tablename from pg_tables where schemaname = 'public'`);
  const names = rows.rows.map((r) => `"${r.tablename}"`).join(", ");
  if (names) await db.execute(sql.raw(`truncate ${names} restart identity cascade`));
  await seedClients(db, { agentsOrigin: AGENTS, baseUrl: BASE });
}

export class CaptureMailer implements Mailer {
  readonly sent: Mail[] = [];
  async send(mail: Mail): Promise<void> {
    this.sent.push(mail);
  }
  /** Wait for a mail to `to` matching `subject` (mail is sent in the background). */
  async waitFor(to: string, subject: RegExp, timeoutMs = 5000): Promise<Mail> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const m = this.sent.find((x) => x.to === to && subject.test(x.subject));
      if (m) return m;
      if (Date.now() > end) throw new Error(`no mail to ${to} matching ${subject}; got ${this.sent.map((x) => x.subject).join(", ")}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }
}

export function firstUrl(text: string): string {
  const m = /https?:\/\/\S+/.exec(text);
  if (!m) throw new Error(`no URL in: ${text}`);
  return m[0];
}

/** In-memory LiteLLM key admin. */
export class FakeKeys implements ModelKeyAdmin {
  readonly keys = new Map<string, KeySettings>();
  readonly calls: string[] = [];
  private n = 0;
  async generate(s: KeySettings): Promise<string> {
    this.calls.push(`generate:${s.alias}`);
    const key = `sk-fake-${++this.n}`;
    this.keys.set(key, { ...s });
    return key;
  }
  async update(key: string, s: KeySettings): Promise<void> {
    this.calls.push(`update:${s.alias}`);
    if (!this.keys.has(key)) throw new Error("no such key");
    this.keys.set(key, { ...s });
  }
  async deleteByAlias(alias: string): Promise<void> {
    this.calls.push(`delete:${alias}`);
    for (const [k, v] of this.keys) if (v.alias === alias) this.keys.delete(k);
  }
  async exists(key: string): Promise<boolean> {
    return this.keys.has(key);
  }
}

/** In-memory Docker: enough of the Engine to exercise convergence. */
export class FakeRuntime implements ContainerRuntime {
  readonly containers = new Map<string, ManagedContainer & { spec: ContainerSpec }>();
  readonly volumes = new Map<string, Record<string, string>>();
  readonly log: string[] = [];
  async inspect(name: string) {
    const c = this.containers.get(name);
    return c ? { id: c.id, name: c.name, state: c.state, labels: c.labels } : null;
  }
  async ensureVolume(name: string, labels: Record<string, string>) {
    if (!this.volumes.has(name)) {
      this.log.push(`volume:create:${name}`);
      this.volumes.set(name, labels);
    }
  }
  async removeVolume(name: string) {
    this.log.push(`volume:remove:${name}`);
    this.volumes.delete(name);
  }
  async create(spec: ContainerSpec) {
    this.log.push(`create:${spec.name}`);
    if (this.containers.has(spec.name)) return;
    this.containers.set(spec.name, {
      id: `id-${spec.name}`,
      name: spec.name,
      state: "stopped",
      labels: { ...spec.labels, [LABEL.configHash]: spec.configHash },
      spec,
    });
  }
  async start(name: string) {
    this.log.push(`start:${name}`);
    const c = this.containers.get(name);
    if (!c) throw new Error(`no container ${name}`);
    c.state = "running";
  }
  async remove(name: string) {
    this.log.push(`remove:${name}`);
    this.containers.delete(name);
  }
  async listManaged() {
    return [...this.containers.values()].map((c) => ({ id: c.id, name: c.name, state: c.state, labels: c.labels }));
  }
  readonly oneShots: OneShot[] = [];
  async runOnce(opts: OneShot) {
    this.oneShots.push(opts);
    return { exitCode: 0, output: "" };
  }
  async exec(_name: string, _cmd: string[]) {
    return { exitCode: 0, output: "" };
  }
}

export interface Harness {
  mailer: CaptureMailer;
  jobs: SyncJob[];
  teamSkillJobs: TeamSkillsJob[];
  keys: FakeKeys;
}

export function installFakes(): Harness {
  const mailer = new CaptureMailer();
  const jobs: SyncJob[] = [];
  const teamSkillJobs: TeamSkillsJob[] = [];
  const keys = new FakeKeys();
  setMailerForTests(mailer);
  setJobSenderForTests(
    async (j) => {
      jobs.push(j);
    },
    async (j) => {
      teamSkillJobs.push(j);
    },
  );
  setModelKeyAdminForTests(keys);
  return { mailer, jobs, teamSkillJobs, keys };
}

/** A tiny cookie jar for driving Better Auth through its HTTP handler. */
export class Browser {
  private readonly jar = new Map<string, string>();

  cookieHeader(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  absorb(res: Response): void {
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const idx = pair?.indexOf("=") ?? -1;
      if (!pair || idx < 0) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      if (value === "" || /max-age=0/i.test(line)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
  }

  async fetch(path: string, init: RequestInit & { json?: unknown; form?: Record<string, string> } = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("origin", new URL(BASE).origin);
    const cookies = this.cookieHeader();
    if (cookies) headers.set("cookie", cookies);
    let body = init.body;
    if (init.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(init.json);
    } else if (init.form) {
      headers.set("content-type", "application/x-www-form-urlencoded");
      body = new URLSearchParams(init.form).toString();
    }
    const req = new Request(new URL(path, BASE), { method: init.method ?? (body ? "POST" : "GET"), headers, body, redirect: "manual" });
    const res = await getAuth().handler(req);
    this.absorb(res);
    return res;
  }

  /** A Request for a route handler, carrying this browser's cookies. */
  request(path: string, init: RequestInit & { json?: unknown } = {}): Request {
    const headers = new Headers(init.headers);
    headers.set("origin", new URL(BASE).origin);
    const cookies = this.cookieHeader();
    if (cookies) headers.set("cookie", cookies);
    let body = init.body;
    if (init.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(init.json);
    }
    return new Request(new URL(path, BASE), { method: init.method ?? (body ? "POST" : "GET"), headers, body });
  }
}

/** Sign up, open the verification link (which signs in), and return the browser and user id. */
export async function signUpVerified(h: Harness, email: string, name = "Test Person"): Promise<{ browser: Browser; userId: string }> {
  const browser = new Browser();
  const res = await browser.fetch("/api/auth/sign-up/email", { json: { email, password: "correct horse battery", name } });
  if (res.status !== 200) throw new Error(`sign-up failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { user: { id: string } };
  const mail = await h.mailer.waitFor(email, /confirm|verify/i);
  const verify = await browser.fetch(new URL(firstUrl(mail.text)).pathname + new URL(firstUrl(mail.text)).search);
  if (verify.status >= 400) throw new Error(`verify failed: ${verify.status}`);
  return { browser, userId: body.user.id };
}

export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}
