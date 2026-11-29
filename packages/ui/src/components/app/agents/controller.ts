"use client";
// The one set of actions behind every coding-agent card (Connections > AI subscriptions and Settings > Coding agents):
// list, live test, the tool's own sign-in (polled until it shows up), the account-wide switch, keys. Nothing here draws.
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../../lib/hermes";
import { useT } from "../../i18n/provider";
import { AGENT_NAME, type AgentInfo, type AgentKey, type AgentsApi, type ConnectInfo, type SignInPhase } from "./types";
import { useAgents, useAgentsApi, useAgentUsage } from "./use-agents";

export const LOGIN_POLL_MS = 3000;
const LOGIN_GIVE_UP_MS = 3 * 60_000;

export function useAgentController(apiOverride?: AgentsApi) {
  const t = useT("app.settings.agents");
  const api = useAgentsApi(apiOverride);
  const [list, setList, reload] = useAgents(api);
  const [usage] = useAgentUsage(api);
  const [checking, setChecking] = useState<Set<AgentKey>>(new Set());
  const [connecting, setConnecting] = useState<Set<AgentKey>>(new Set());
  const [signIn, setSignIn] = useState<Partial<Record<AgentKey, SignInPhase>>>({});
  const [errors, setErrors] = useState<Partial<Record<AgentKey, string>>>({});
  const dead = useRef(false);
  useEffect(() => { dead.current = false; return () => { dead.current = true; }; }, []);

  const patch = useCallback((id: AgentKey, p: Partial<AgentInfo>) => setList((l) => (l.state === "ready" ? { state: "ready", data: l.data.map((a) => (a.id === id ? { ...a, ...p } : a)) } : l)), [setList]);
  const mark = (setter: typeof setChecking, id: AgentKey, on: boolean) => setter((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  const setErr = (id: AgentKey, m: string | null) => setErrors((e) => { const n = { ...e }; if (m) n[id] = m; else delete n[id]; return n; });

  const setPhase = (id: AgentKey, ph: SignInPhase | null) => setSignIn((m) => { const n = { ...m }; if (ph) n[id] = ph; else delete n[id]; return n; });

  const refresh = useCallback(async () => { const l = await api.list(); if (!dead.current) setList({ state: "ready", data: l }); }, [api, setList]);

  const test = useCallback(async (id: AgentKey) => {
    setErr(id, null); mark(setChecking, id, true);
    try {
      const r = await api.check(id);
      patch(id, { check: { state: r.ok ? "ok" : "failed", at: new Date().toISOString(), ms: r.ms, message: r.ok ? null : r.message || t("testFailed") } });
    } catch (e) {
      patch(id, { check: { state: "failed", at: new Date().toISOString(), ms: null, message: errorMessage(e) || t("testFailed") } });
    } finally { mark(setChecking, id, false); }
  }, [api, patch, t]);

  /** Press Sign in: say so at once, start the tool's own login, then watch `list` every 3 s (up to 3 min) until it reports signed in.
   *  Resolves true when the agent is signed in, false when it failed or timed out (the reason is in `signIn[id]` and `errors[id]`). */
  async function connect(id: AgentKey): Promise<boolean> {
    setErr(id, null); mark(setConnecting, id, true); setPhase(id, { kind: "starting" });
    let info: ConnectInfo = {};
    try {
      info = (await api.connect(id)) ?? {};
      if (info.started === false || info.error) throw new Error(info.error || t("connectFailed", { agent: AGENT_NAME[id] }));
      setPhase(id, { kind: "waiting", method: info.method ?? "browser", url: info.url ?? null, command: info.command ?? null });
      const until = Date.now() + LOGIN_GIVE_UP_MS;
      while (!dead.current && Date.now() < until) {
        await new Promise((r) => setTimeout(r, LOGIN_POLL_MS));
        const l = await api.list();
        if (dead.current) return false;
        setList({ state: "ready", data: l });
        if (l.find((a) => a.id === id)?.loggedIn) { setPhase(id, null); mark(setConnecting, id, false); await test(id); return true; }
      }
      if (dead.current) return false;
      setErr(id, t("connectTimeout", { agent: AGENT_NAME[id] }));
      setPhase(id, { kind: "failed", reason: "", timedOut: true, command: info.command ?? null });
    } catch (e) {
      const reason = errorMessage(e);
      setErr(id, `${t("connectFailed", { agent: AGENT_NAME[id] })} ${reason}`.trim());
      if (!dead.current) setPhase(id, { kind: "failed", reason, timedOut: false, command: info.command ?? null });
    } finally { if (!dead.current) mark(setConnecting, id, false); }
    return false;
  }

  /** Fallback for a tool that signs in only inside its own terminal (or when the browser never opened): Terminal runs the login. */
  async function openTerminal(id: AgentKey) {
    if (!api.openTerminal) return;
    try { await api.openTerminal(id); } catch (e) { setPhase(id, { kind: "failed", reason: errorMessage(e), timedOut: false, command: null }); return; }
    void connectWatch(id);
  }
  async function connectWatch(id: AgentKey) {
    setPhase(id, { kind: "waiting", method: "terminal", url: null, command: null }); mark(setConnecting, id, true);
    const until = Date.now() + LOGIN_GIVE_UP_MS;
    try {
      while (!dead.current && Date.now() < until) {
        await new Promise((r) => setTimeout(r, LOGIN_POLL_MS));
        const l = await api.list();
        if (dead.current) return;
        setList({ state: "ready", data: l });
        if (l.find((a) => a.id === id)?.loggedIn) { setPhase(id, null); mark(setConnecting, id, false); await test(id); return; }
      }
      if (!dead.current) setPhase(id, { kind: "failed", reason: "", timedOut: true, command: null });
    } catch { if (!dead.current) setPhase(id, { kind: "failed", reason: "", timedOut: true, command: null }); }
    finally { if (!dead.current) mark(setConnecting, id, false); }
  }

  async function toggle(id: AgentKey, on: boolean) {
    patch(id, { enabled: on });
    try { await api.setEnabled(id, on); } catch (e) { patch(id, { enabled: !on }); setErr(id, errorMessage(e)); }
  }
  async function clearKey(id: AgentKey) {
    try { await api.clearKey(id); await refresh(); } catch (e) { setErr(id, errorMessage(e)); }
  }

  const usageOf = (id: AgentKey) => (usage.state === "ready" ? usage.data.find((u) => u.agent === id) : undefined);
  return { api, list, reload, refresh, checking, connecting, signIn, errors, test, connect, openTerminal, toggle, clearKey, usageOf };
}
export type AgentController = ReturnType<typeof useAgentController>;
