// A fake teammate instance for dev-fake (E6.3). When control delivers a task (POST {edge}/u/api/sessions/:id/chat/stream
// with the teammate's access token), this stands in for the python runtime + the model: it reads the task message, picks
// the tool calls a model would make, and drives them through the REAL control endpoints exactly like
// `hermes_plugin/policy.py` does: `GET /internal/org/context`, `POST /internal/agents/execution` (accepted proposals),
// `POST /internal/policy/evaluate`, then `propose` (shadow) / wait on `GET /internal/policy/approvals/:id` (approve) /
// run the tool (`POST /internal/agents/mail/send` for send_email), and finally `POST /internal/agents/report`.
// The turn's SSE stream stays open until the script ends, so control sees a real running task.
//
// The "model" is a few rules over the task text (never shown to anyone):
//   "<n> invoices" / "invoice"         → n × connected_api POST /bills (one proposal per invoice in shadow)
//   an email address + email/send/reply → send_email to that address (an inbound email task replies to its sender)
//   pay/payment + an amount             → request_payment {amount, currency, payee}
//   anything else                       → just a report
// The instance claims `tainted: false` on purpose: control applies the run's inherited taint (inbound outside email).
import type { FastifyInstance } from "fastify";
import type { FakeDriver } from "../src/drivers/fake";
import { argsHash } from "../src/services/agents";

interface Inject { (o: { method: "GET" | "POST"; url: string; payload?: unknown }): Promise<{ status: number; body: Record<string, unknown> }> }
interface Step { tool: string; args: Record<string, unknown> }
export interface FakeInstanceEvent { at: string; userId: string; sessionId: string; kind: string; detail: unknown }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const VENDORS = ["Hexcore Motors", "Nordlight Optics", "Bramble Logistics", "Quillfield Paper", "Cobalt Freight", "Ostara Tools", "Lumen Cable", "Tidewell Water", "Kestrel Print", "Juniper Clean", "Arden Steel", "Pike Electric"];

export function planSteps(message: string): Step[] {
  const text = message.replace(/\nTask id: [\s\S]*$/, "");
  const lower = text.toLowerCase();
  const steps: Step[] = [];
  const pay = /\b(pay|payment)\b/i.test(text) ? /\$\s?([\d,]+(?:\.\d{2})?)/.exec(text) : null;
  if (pay) {
    const amount = Number(pay[1]!.replace(/,/g, "")); // major units, like the python tool
    const payee = /\bto ([A-Z][\w&.' -]{2,40}?)(?:\s+for\b|[.,\n]|$)/.exec(text)?.[1]?.trim() ?? "Hexcore Motors";
    steps.push({ tool: "request_payment", args: { amount, currency: "usd", payee, memo: "Invoice INV-1040" } });
    return steps;
  }
  const emails = [...new Set(text.match(EMAIL) ?? [])].filter((e) => !/@work\.vixi\.example$/i.test(e));
  if (emails.length && /\b(email|e-mail|send|reply|write)\b/.test(lower)) {
    const fromLine = /^Email from (?:[^<\n]*<)?([^>\s]+@[^>\s]+)>?:/m.exec(text)?.[1];
    const to = fromLine ?? emails[0]!;
    const subject = /\(via email\): (.+)/.exec(text)?.[1]?.trim() ?? /: (.+)$/m.exec(text)?.[1]?.trim() ?? "Following up";
    return [{ tool: "send_email", args: { to: [to], subject: fromLine ? `Re: ${subject}` : subject.slice(0, 120), text: `Hi,\n\nFollowing up on "${subject.slice(0, 120)}". Our W-9 and remittance details are attached to our vendor profile; reply here with any questions.\n\nThanks,\nPenny (AI teammate)` } }];
  }
  const inv = /(\d+)\s+invoices?/i.exec(text);
  if (inv) {
    const n = Math.min(Number(inv[1]), 20);
    for (let i = 0; i < n; i++) {
      steps.push({ tool: "connected_api", args: { provider: "accounting", method: "POST", path: "/bills", vendor: VENDORS[i % VENDORS.length], invoice: `INV-${1040 + i}`, amountCents: 12_000 + i * 2_350 } });
    }
    return steps;
  }
  return steps;
}

/**
 * Wires the responder: returns a fetch for the edge's `chat/stream` and an event log. `inject` calls the real control
 * routes in-process; the instance token comes from the FakeDriver service of the token's user (what the runtime holds).
 */
export function fakeInstance(o: { app: () => FastifyInstance; driver: FakeDriver; approvalWaitMs?: number; log?: (m: string) => void }) {
  const events: FakeInstanceEvent[] = [];
  const running = new Set<Promise<void>>();
  const note = (userId: string, sessionId: string, kind: string, detail: unknown) => {
    events.push({ at: new Date().toISOString(), userId, sessionId, kind, detail });
    o.log?.(`[fake-instance] ${kind} ${JSON.stringify(detail).slice(0, 200)}`);
  };

  function injector(userId: string): Inject | null {
    const svc = [...o.driver.services.values()].find((s) => s.spec.userId === userId);
    const token = svc?.env.HERMES_INSTANCE_TOKEN;
    if (!token) return null;
    return async (r) => {
      const res = await o.app().inject({ method: r.method, url: r.url, headers: { authorization: `Instance ${token}` }, ...(r.payload !== undefined ? { payload: r.payload as object } : {}) });
      let body: Record<string, unknown> = {};
      try { body = res.json() as Record<string, unknown>; } catch { /* empty */ }
      return { status: res.statusCode, body };
    };
  }

  async function run(userId: string, sessionId: string, message: string) {
    const call = injector(userId);
    if (!call) { note(userId, sessionId, "no_instance", {}); return; }
    const runRef = { sessionId };
    const ctxRes = await call({ method: "GET", url: "/internal/org/context" });
    const agent = ctxRes.body.agent as { stage?: string } | null | undefined;
    note(userId, sessionId, "context", { status: ctxRes.status, stage: agent?.stage ?? null });

    // An accepted proposal to execute (python: `_matching_execution`).
    const ex = await call({ method: "POST", url: "/internal/agents/execution", payload: { runRef } });
    const execution = (ex.body.execution ?? null) as { proposalId: string; tool: string; args: Record<string, unknown>; argsHash: string; token: string } | null;
    const steps: Step[] = execution ? [{ tool: execution.tool, args: execution.args }] : planSteps(message);
    const done: string[] = [];
    let blocked: string | null = null;

    for (const s of steps) {
      const context: Record<string, unknown> = { tainted: false, taintReasons: [], runRef, stage: agent?.stage ?? null, mode: null, classification: null, recipients: Array.isArray(s.args.to) ? s.args.to : [] };
      if (execution) context.execution = { proposalId: execution.proposalId, token: execution.token, argsHash: execution.argsHash };
      const ev = await call({ method: "POST", url: "/internal/policy/evaluate", payload: { tool: s.tool, args: s.args, context } });
      const decision = String(ev.body.decision ?? (ev.status === 401 ? "unauthorized" : "error"));
      note(userId, sessionId, "evaluate", { tool: s.tool, status: ev.status, decision, reason: ev.body.reason, approvalId: ev.body.approvalId ?? null });
      if (ev.status === 401) { blocked = "My access was revoked (kill switch)."; break; }
      if (decision === "propose") {
        const p = await call({ method: "POST", url: "/internal/agents/propose", payload: { action: s.tool, args: s.args, reason: String(ev.body.reason ?? "Shadow mode: proposed, not executed."), runRef, tainted: false, exec: s.args, argsHash: argsHash(s.args) } });
        note(userId, sessionId, "propose", { tool: s.tool, status: p.status, id: p.body.id });
        continue;
      }
      if (decision === "deny") { blocked = `Blocked by policy: ${String(ev.body.reason ?? s.tool)}`; continue; }
      let grant: Record<string, unknown> = {};
      if (decision === "approve") {
        const approvalId = String(ev.body.approvalId ?? "");
        const deadline = Date.now() + (o.approvalWaitMs ?? 15 * 60_000);
        let status = "pending";
        while (Date.now() < deadline) {
          const a = await call({ method: "GET", url: `/internal/policy/approvals/${approvalId}` });
          if (a.status === 401) { status = "revoked"; break; }
          status = String(a.body.status ?? "pending");
          if (status !== "pending") break;
          await sleep(750);
        }
        note(userId, sessionId, "approval", { tool: s.tool, approvalId, status });
        if (status !== "approved") { blocked = `Not approved: ${s.tool} (${status}).`; continue; }
        grant = { approvalId };
      } else if (decision !== "allow") { blocked = `Couldn't check policy (${decision}).`; continue; }
      if (execution) grant = { execution: { proposalId: execution.proposalId, token: execution.token } };
      // Run the tool. send_email is the only one with a control-side effect; the rest act in the (fake) outside world.
      if (s.tool === "send_email") {
        const m = await call({ method: "POST", url: "/internal/agents/mail/send", payload: {
          to: s.args.to, subject: s.args.subject, text: s.args.text, runRef, tainted: false, taintReasons: [], ...grant,
        } });
        note(userId, sessionId, "mail_send", { status: m.status, id: m.body.id ?? null, error: m.body.error ?? null });
        if (m.status !== 200 && m.status !== 201) { blocked = `Email not sent (${m.status}).`; continue; }
      } else {
        await call({ method: "POST", url: "/internal/audit/event", payload: { action: `tool.${s.tool}`, runRef, detail: { args: s.args, ...grant } } });
        note(userId, sessionId, "tool", { tool: s.tool });
      }
      done.push(s.tool);
    }

    const summary = blocked ?? (done.length ? `Done: ${done.join(", ")}.` : steps.length ? `Proposed ${steps.length} action${steps.length === 1 ? "" : "s"} for review.` : "Read it; nothing to do.");
    const rep = await call({ method: "POST", url: "/internal/agents/report", payload: {
      summary, details: summary, status: blocked ? "blocked" : "done", runRef, tainted: false, taintReasons: [],
    } });
    note(userId, sessionId, "report", { status: rep.status, summary });
  }

  /** The edge's `POST /u/api/sessions/:id/chat/stream` for a teammate: an SSE stream open until the script ends. */
  function chatStream(url: string, init: RequestInit): Response {
    const sessionId = decodeURIComponent(/\/u\/api\/sessions\/([^/]+)\/chat\/stream$/.exec(url)![1]!);
    const bearer = String((init.headers as Record<string, string> | undefined)?.authorization ?? "").replace(/^Bearer /, "");
    let userId = "";
    try { userId = String((JSON.parse(Buffer.from(bearer.split(".")[1]!, "base64url").toString()) as { sub?: string }).sub ?? ""); } catch { /* bad token */ }
    const message = String((JSON.parse(String(init.body ?? "{}")) as { message?: string }).message ?? "");
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode("event: run.started\ndata: {}\n\n"));
        // Let control record the session's delivery before the instance starts calling back.
        const p = sleep(300).then(() => run(userId, sessionId, message)).catch((e) => note(userId, sessionId, "error", String(e)))
          .finally(() => { try { c.enqueue(enc.encode("event: run.completed\ndata: {}\n\n")); c.close(); } catch { /* closed */ } running.delete(p); });
        running.add(p);
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  }

  return { chatStream, events, idle: () => Promise.allSettled([...running]) };
}
