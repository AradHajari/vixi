"use client";
// The caller's organization (GET /orgs/current), shared by the app shell's Work entry and the /app/work area.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { HermesClient, OrgCurrent } from "@hermes/client";
import { errorMessage } from "../../lib/hermes";
import { useApp } from "../app/app-root";
import { useT } from "../i18n/provider";

type OrgState = { uid: string | null; status: "loading" | "ready" | "error"; cur: OrgCurrent | null; error: string | null };
let state: OrgState = { uid: null, status: "loading", cur: null, error: null };
const subs = new Set<() => void>();
let inflight: Promise<void> | null = null;
const set = (s: Partial<OrgState>) => { state = { ...state, ...s }; subs.forEach((f) => f()); };
const HINT = (uid: string) => `tavix:work:has-org:${uid}`;

/** Loads (or reloads) the caller's org. A 403/404 means "not in an organization" (cur = null). */
export function loadOrg(client: HermesClient, uid: string, force = false): Promise<void> {
  if (state.uid !== uid) { state = { uid, status: "loading", cur: null, error: null }; inflight = null; }
  if (inflight && !force) return inflight;
  if (state.status === "ready" && !force) return Promise.resolve();
  inflight = client.work.currentOrg().then(
    (cur) => { set({ status: "ready", cur, error: null }); try { localStorage.setItem(HINT(uid), workOrg(cur) ? "1" : "0"); } catch { /* private mode */ } },
    (e) => set({ status: state.cur ? "ready" : "error", error: errorMessage(e) }),
  ).finally(() => { inflight = null; });
  return inflight;
}
export function setOrg(cur: OrgCurrent | null) {
  set({ status: "ready", cur, error: null });
  try { if (state.uid) localStorage.setItem(HINT(state.uid), workOrg(cur) ? "1" : "0"); } catch { /* ignore */ }
}

export function useOrgState() {
  const { client, user } = useApp();
  const s = useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => state, () => state);
  useEffect(() => { void loadOrg(client, user.id); }, [client, user.id]);
  return s.uid === user.id ? s : { uid: user.id, status: "loading" as const, cur: null, error: null };
}

/** School orgs (Vixi AI School) use the Learn school console, not the Work area. */
const workOrg = (cur: OrgCurrent | null) => !!cur && cur.org.kind !== "school";

/** For the shell: true/false once known (false for school orgs); before that, the last known answer from this browser (no tab-bar jump). */
export function useHasOrg(): boolean | null {
  const { user } = useApp();
  const s = useOrgState();
  const [hint, setHint] = useState<boolean | null>(null);
  useEffect(() => { try { const v = localStorage.getItem(HINT(user.id)); setHint(v === null ? null : v === "1"); } catch { /* ignore */ } }, [user.id]);
  return s.status === "ready" ? workOrg(s.cur) : hint;
}

// ---------- the /app/work context ----------
export interface WorkCtx {
  client: HermesClient;
  cur: OrgCurrent;
  can: (...perms: string[]) => boolean;
  reload: () => Promise<void>;
  setCur: (c: OrgCurrent) => void;
  toast: (text: string, kind?: "info" | "success" | "error") => void;
  pendingApprovals: number | null;
  refreshApprovals: () => void;
  myId: string;
  /** Names for the ids the API returns: org members (members.read) and teammates. */
  people: Record<string, { name: string; kind: "person" | "agent" }>;
  groups: Record<string, string>;
  /** A person's or teammate's name ("You" for the caller); `fallback` when unknown. */
  who: (id: string | null | undefined, fallback?: string) => string;
  refreshPeople: () => void;
}
const Ctx = createContext<WorkCtx | null>(null);
export function useWork(): WorkCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useWork outside WorkProvider");
  return c;
}

/** Areas of the work app and who sees them (CONTRACT §1.1 permissions). Viewers get Ask only. */
export const AREA_PERMS = {
  home: ["chat.personal"],
  ask: ["knowledge.ask"],
  spaces: ["chat.personal"],
  teammates: ["chat.personal"],
  workflows: ["chat.personal"],
  approvals: ["chat.personal"],
  admin: ["members.manage", "org.manage", "policy.manage", "audit.read", "billing.manage"],
} as const;
export const ADMIN_SECTIONS = [
  { id: "members", icon: "users", perms: ["members.read"] },
  { id: "groups", icon: "group", perms: ["members.read"] },
  { id: "domains", icon: "globe", perms: ["org.manage"] },
  // Control allows SSO/SCIM settings to the owner and security admins only (a role check, not a permission).
  // `feature`: the plan feature it needs (Business and up); locked sections stay openable and show a plan lock.
  { id: "sso", icon: "key", perms: ["policy.manage"], roles: ["owner", "security_admin"], feature: "sso" },
  { id: "slack", icon: "chat", perms: ["org.manage"] },
  { id: "teams", icon: "users", perms: ["org.manage"] },
  { id: "gchat", icon: "chat", perms: ["org.manage"] },
  { id: "policies", icon: "shield", perms: ["policy.manage"] },
  { id: "audit", icon: "list", perms: ["audit.read"] },
  { id: "billing", icon: "card", perms: ["billing.manage"] },
  { id: "analytics", icon: "chart", perms: ["audit.read"] },
  { id: "exposure", icon: "eye", perms: ["policy.manage", "org.manage"] },
  { id: "kill", icon: "power", perms: ["policy.manage"] },
] as const;
export type AdminSection = (typeof ADMIN_SECTIONS)[number]["id"];
/** Whether this role (with these permissions) can open an admin section; same rule as the API. */
export function canOpenSection(s: (typeof ADMIN_SECTIONS)[number], can: (...p: string[]) => boolean, role: string): boolean {
  const roles = "roles" in s ? (s.roles as readonly string[]) : null;
  return can(...s.perms) && (!roles || roles.includes(role));
}

/** An `approval` account event about an org approval (asked, decided, expired); payment approvals use the same kind. */
export const isOrgApprovalFrame = (b: unknown): boolean =>
  !!b && typeof b === "object" && typeof (b as { kind?: unknown }).kind === "string" && (b as { kind: string }).kind.startsWith("org_approval");

export function WorkProvider({ cur, children }: { cur: OrgCurrent; children: ReactNode }) {
  const { client, user, toast, onEvent, onReconnect } = useApp();
  const t = useT("app.work.org");
  const can = useCallback((...perms: string[]) => perms.some((p) => cur.permissions.includes(p)), [cur.permissions]);
  const [pending, setPending] = useState<number | null>(null);
  const refreshApprovals = useCallback(() => {
    if (!cur.permissions.includes("chat.personal")) return;
    client.work.approvals({ status: "pending" }).then((a) => setPending(a.length), () => undefined);
  }, [client, cur.permissions]);
  useEffect(() => {
    refreshApprovals();
    // Asked, decided or expired on any device (control sends `approval` to the approver and the requester), or frames
    // lost while the socket was down: the waiting count is read again.
    const offEv = onEvent("approval", (b) => { if (isOrgApprovalFrame(b)) refreshApprovals(); });
    const offRe = onReconnect(refreshApprovals);
    return () => { offEv(); offRe(); };
  }, [refreshApprovals, onEvent, onReconnect]);
  const [people, setPeople] = useState<WorkCtx["people"]>({});
  const [groups, setGroups] = useState<Record<string, string>>({});
  const refreshPeople = useCallback(() => {
    const readMembers = cur.permissions.includes("members.read");
    Promise.all([
      readMembers ? client.work.members().catch(() => []) : Promise.resolve([]),
      cur.permissions.includes("chat.personal") ? client.work.agents().catch(() => []) : Promise.resolve([]),
      readMembers ? client.work.groups().catch(() => []) : Promise.resolve([]),
    ]).then(([ms, ags, gs]) => {
      const next: WorkCtx["people"] = {};
      for (const m of ms) next[m.userId] = { name: m.name, kind: m.kind };
      for (const a of ags) next[a.id] = { name: a.name, kind: "agent" };
      setPeople(next);
      setGroups(Object.fromEntries(gs.map((g) => [g.id, g.name])));
    }, () => undefined);
  }, [client, cur.permissions]);
  useEffect(() => { refreshPeople(); }, [refreshPeople]);
  const who = useCallback((id: string | null | undefined, fallback = t("who.someone")) => (!id ? fallback : id === user.id ? t("who.you") : people[id]?.name ?? fallback), [people, user.id, t]);
  const value = useMemo<WorkCtx>(() => ({
    client, cur, can, toast, myId: user.id, pendingApprovals: pending, refreshApprovals, people, groups, who, refreshPeople,
    reload: () => loadOrg(client, user.id, true), setCur: (c) => setOrg(c),
  }), [client, cur, can, toast, user.id, pending, refreshApprovals, people, groups, who, refreshPeople]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
