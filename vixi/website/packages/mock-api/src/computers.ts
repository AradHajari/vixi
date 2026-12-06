// Mock of the control room: the instance's node list with computer-control status, remote approvals for computer
// actions (first answer wins between the phone and the Mac) and the remote emergency stop. In memory, per user.
// Real behaviour is specified in docs/handoffs/control-room-server-todo.md.
import type http from "node:http";
import { randomUUID } from "node:crypto";
import type { ComputerNode, ComputerStatus, NodeApproval } from "../../protocol/src/index.ts";
import { nodeApprovalProofString } from "../../protocol/src/index.ts";

interface Deps {
  json: (res: http.ServerResponse, status: number, body?: unknown) => void;
  err: (res: http.ServerResponse, status: number, code: string, message: string) => void;
  push: (userId: string, frame: { ch: string; kind: string; body?: unknown }) => void;
  /** The user's paired computers (devices with platform "node"). */
  nodesOf: (userId: string) => Array<{ id: string; name: string; os: string | null; lastSeenAt: string | null }>;
  body: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  /** The phone's registered biometric payment key (what control returns at GET /v1/devices/payment-keys). */
  paymentKeyOf: (userId: string, deviceId: string) => string | null;
  /** Ed25519 verify (base64url key, message, base64url signature). */
  verifySig: (publicKey: string, message: string, sig: string) => boolean;
}

interface Rec extends NodeApproval { userId: string; usedSigs?: Set<string>; answer?: { by: "phone" | "mac" | "stop" | "timeout"; allow: boolean } }

const READY: ComputerStatus = { installed: true, permissions: { accessibility: true, screen_recording: true }, apps: 2, approval: true, stopped: false, ready: true };

export function createComputers(d: Deps) {
  const status = new Map<string, { online: boolean; computer_status: ComputerStatus | null }>();
  const approvals = new Map<string, Rec>();
  const stops: string[] = [];

  const view = (userId: string, n: ReturnType<Deps["nodesOf"]>[number]): ComputerNode => {
    const s = status.get(n.id) ?? { online: true, computer_status: /mac|darwin/i.test(n.os ?? "") ? READY : null };
    const cs = s.computer_status ? { ...s.computer_status, ready: ready(s.computer_status) } : null;
    return { id: n.id, node_id: n.id, name: n.name, os: n.os ?? "linux", online: s.online, last_seen: n.lastSeenAt, caps: ["terminal", "file.read", ...(cs?.ready ? ["computer_use"] : []), "approval.remote", "control.remote"], computer: true, platform: /mac|darwin/i.test(n.os ?? "") ? "macos" : /win/i.test(n.os ?? "") ? "windows" : "linux", computer_control_supported: /mac|darwin/i.test(n.os ?? ""), computer_status: cs };
  };
  const ready = (c: ComputerStatus) => c.installed && c.permissions.accessibility && c.permissions.screen_recording && c.apps > 0 && !c.stopped;
  const expire = () => { const now = Date.now(); for (const a of approvals.values()) if (!a.answer && a.expiresAt <= now) a.answer = { by: "timeout", allow: false }; };
  const pendingOf = (userId: string): NodeApproval[] => {
    expire();
    return [...approvals.values()].filter((a) => a.userId === userId && !a.answer).map(({ userId: _u, answer: _a, usedSigs: _s, ...rest }) => rest);
  };
  const nudge = (userId: string) => d.push(userId, { ch: "events", kind: "node_approval", body: { pending: pendingOf(userId).length } });

  function create(userId: string, nodeId: string, summary: string, ttlMs = 60_000): Rec {
    const node = d.nodesOf(userId).find((n) => n.id === nodeId) ?? d.nodesOf(userId)[0];
    const rec: Rec = { id: randomUUID().replace(/-/g, ""), userId, nodeId: node?.id ?? nodeId, nodeName: node?.name ?? "Mac", kind: "computer", summary, expiresAt: Date.now() + ttlMs, nonce: randomUUID().replace(/-/g, "") };
    approvals.set(rec.id, rec);
    nudge(userId);
    return rec;
  }
  function answer(id: string, by: "phone" | "mac", allow: boolean): "ok" | "gone" {
    expire();
    const a = approvals.get(id);
    if (!a || a.answer) return "gone";
    a.answer = { by, allow };
    nudge(a.userId);
    return "ok";
  }

  return {
    /** Edge routes under /u/hermes-cloud/. True when handled. */
    async handle(req: http.IncomingMessage, res: http.ServerResponse, inner: string, userId: string): Promise<boolean> {
      const m = req.method ?? "GET";
      let mm: RegExpMatchArray | null;
      if (inner === "/hermes-cloud/nodes" && m === "GET") {
        d.json(res, 200, { nodes: d.nodesOf(userId).map((n) => view(userId, n)), inflight: [] });
        return true;
      }
      if (inner === "/hermes-cloud/node-approvals" && m === "GET") { d.json(res, 200, { approvals: pendingOf(userId) }); return true; }
      if ((mm = inner.match(/^\/hermes-cloud\/node-approvals\/([^/]+)$/)) && m === "POST") {
        const b = await d.body(req);
        if (typeof b.allow !== "boolean") { d.err(res, 400, "invalid", "allow must be true or false"); return true; }
        const a = approvals.get(decodeURIComponent(mm[1]!));
        if (!a || a.userId !== userId) { d.err(res, 404, "not_found", "No such approval."); return true; }
        // What the real computer does (python/hermes_node phone_keys.py): an Allow is honoured only with a fresh signature by one of the
        // user's phone payment keys over (request id, node id, decision, ts, nonce). Unsigned or wrong: refused, the request stays open.
        if (b.allow === true && !a.answer) {
          const sig = b.sig, ts = b.ts, signer = b.signer, nonce = b.nonce;
          const key = typeof signer === "string" ? d.paymentKeyOf(userId, signer) : null;
          const ok = typeof sig === "string" && typeof ts === "number" && Number.isInteger(ts) && typeof nonce === "string" && nonce === a.nonce && !!key
            && Math.abs(Date.now() / 1000 - ts) <= 120 && !(a.usedSigs ?? new Set()).has(sig) && d.verifySig(key, nodeApprovalProofString(a.id, a.nodeId, true, ts, nonce), sig);
          if (!ok) { d.err(res, 403, "signature_rejected", "Your computer didn't accept the phone's confirmation."); return true; }
          (a.usedSigs ??= new Set()).add(sig as string);
        }
        if (answer(a.id, "phone", b.allow) === "gone") { d.err(res, 409, "approval_not_pending", "Already answered or expired."); return true; }
        d.json(res, 200, { resolved: true });
        return true;
      }
      if ((mm = inner.match(/^\/hermes-cloud\/nodes\/([^/]+)\/stop$/)) && m === "POST") {
        const id = decodeURIComponent(mm[1]!);
        const n = d.nodesOf(userId).find((x) => x.id === id);
        if (!n) { d.err(res, 404, "not_found", "No such computer."); return true; }
        const cur = status.get(id) ?? { online: true, computer_status: /mac|darwin/i.test(n.os ?? "") ? READY : null };
        if (!cur.online) { d.err(res, 409, "node_offline", `${n.name} is offline.`); return true; }
        status.set(id, { ...cur, computer_status: cur.computer_status ? { ...cur.computer_status, stopped: true, ready: false } : null });
        for (const a of approvals.values()) if (a.userId === userId && a.nodeId === id && !a.answer) a.answer = { by: "stop", allow: false };
        stops.push(id);
        nudge(userId);
        d.json(res, 200, { stopped: true });
        return true;
      }
      return false;
    },
    /** Test hooks (/__mock/computer/*). */
    setStatus(deviceId: string, patch: { online?: boolean; computer_status?: Partial<ComputerStatus> | null }) {
      const cur = status.get(deviceId) ?? { online: true, computer_status: READY };
      const cs = patch.computer_status === null ? null : patch.computer_status ? { ...(cur.computer_status ?? READY), ...patch.computer_status } : cur.computer_status;
      status.set(deviceId, { online: patch.online ?? cur.online, computer_status: cs });
    },
    /** Online flag only (server.ts setDeviceOnline); `os` picks the same default status as `view` for a computer not seen yet. */
    setOnline(deviceId: string, online: boolean, os: string | null) {
      const cur = status.get(deviceId) ?? { online: true, computer_status: /mac|darwin/i.test(os ?? "") ? READY : null };
      status.set(deviceId, { ...cur, online });
    },
    create, answer,
    state: () => ({ approvals: [...approvals.values()], stops: [...stops] }),
    reset() { status.clear(); approvals.clear(); stops.length = 0; },
  };
}
