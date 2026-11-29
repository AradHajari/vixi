// Vixi AI for Work state: the current org (drives whether the Work tab shows), pending approvals and teammates.
// Push (G-16 APNs/FCM) isn't wired yet, so approvals are polled while the app is in the foreground, and a new one
// raises an in-app banner that deep-links to it (tavix://work/approvals/:id). Separate from store.ts on purpose.
import type { OrgCurrent } from "@hermes/protocol";
import { useRef, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { hermes } from "./hermes";
import { cacheStore } from "./storage";
import { newApprovals, workApi, type Agent, type Approval, type MyInvite } from "./work";

export const work = workApi(hermes);

export interface WorkState {
  /** undefined = not checked yet, null = not in an organization. */
  org: OrgCurrent | null | undefined;
  approvals: Approval[] | null;
  agents: Agent[] | null;
  /** Invites waiting for this account while it's in no organization (null = not loaded). */
  invites: MyInvite[] | null;
  /** The newest approval that arrived while the app was open (in-app banner). */
  banner: Approval | null;
  error: string | null;
}
const CACHE_KEY = "tavix.work.v1";
const initial: WorkState = { org: undefined, approvals: null, agents: null, invites: null, banner: null, error: null };
let state: WorkState = initial;
const listeners = new Set<() => void>();

export const getWork = () => state;
export function setWork(p: Partial<WorkState> | ((s: WorkState) => Partial<WorkState>)) {
  const patch = typeof p === "function" ? p(state) : p;
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
  if ("org" in patch || "agents" in patch) void cacheStore.set(CACHE_KEY, { org: state.org ?? null, agents: state.agents });
}
const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };
export function useWork<T>(sel: (s: WorkState) => T): T {
  const ref = useRef<{ s: WorkState; v: T } | null>(null);
  const get = () => {
    if (!ref.current || ref.current.s !== state) ref.current = { s: state, v: sel(state) };
    return ref.current.v;
  };
  return useSyncExternalStore(subscribe, get, get);
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function restoreWork() {
  const c = await cacheStore.get<{ org: OrgCurrent | null; agents: Agent[] | null }>(CACHE_KEY);
  if (c && state.org === undefined) setWork({ org: c.org, agents: c.agents });
}

export async function refreshOrg() {
  try {
    const org = await work.currentOrg();
    setWork({ org, error: null });
    if (org) { setWork({ invites: null }); await Promise.all([refreshApprovals(), refreshAgents()]); }
    else { setWork({ approvals: null, agents: null }); await refreshInvites(); }
  } catch (e) {
    setWork({ error: msg(e) });
  }
}

export async function refreshInvites() {
  try { setWork({ invites: await work.myInvites() }); } catch { setWork((s) => ({ invites: s.invites ?? [] })); }
}

export async function refreshApprovals() {
  if (!state.org) return;
  try {
    const next = await work.approvals("pending");
    const fresh = newApprovals(state.approvals, next);
    setWork((s) => ({ approvals: next, banner: fresh.length ? fresh[fresh.length - 1]! : s.banner && next.some((a) => a.id === s.banner!.id) ? s.banner : null }));
  } catch { /* offline: keep the last list */ }
}

export async function refreshAgents() {
  if (!state.org) return;
  try { setWork({ agents: await work.agents() }); } catch { /* keep cached */ }
}

/** Drops a decided approval locally right away. */
export function removeApproval(id: string) {
  setWork((s) => ({ approvals: (s.approvals ?? []).filter((a) => a.id !== id), banner: s.banner?.id === id ? null : s.banner }));
}
/** Marks an approval decided locally (it stays listed with its outcome until the next poll replaces the list). */
export function markDecided(id: string, status: "approved" | "denied") {
  setWork((s) => ({ approvals: (s.approvals ?? []).map((a) => (a.id === id ? { ...a, status } : a)), banner: s.banner?.id === id ? null : s.banner }));
}
export const dismissBanner = () => setWork({ banner: null });

// ---------- polling ----------
export const POLL_MS = 20_000;
let timer: ReturnType<typeof setInterval> | null = null;
let sub: { remove(): void } | null = null;

export function startWork() {
  void restoreWork().then(refreshOrg);
  if (timer) return;
  timer = setInterval(() => { if (AppState.currentState === "active" && state.org) void refreshApprovals(); }, POLL_MS);
  sub = AppState.addEventListener("change", (s) => { if (s === "active") void refreshOrg(); });
}

export async function stopWork() {
  if (timer) clearInterval(timer);
  timer = null;
  sub?.remove();
  sub = null;
  await cacheStore.remove(CACHE_KEY);
  setWork(initial);
}

export const pendingApprovalCount = (s: WorkState) => (s.approvals ?? []).filter((a) => a.status === "pending").length;
