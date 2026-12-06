// Stand-in for packages/ui/src/components/app/app-root.tsx in the helper-tree harness (team-vite.mjs swaps the module in
// when anything imports app-root): the same `useApp()` surface, backed by a fake client, one paired Mac mini and Windows PC,
// recorded toasts and an `onEvent` bus the scene runner drives. Never shipped: only the harness imports it.
import "@vixi/ui/components/app/app.css";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { DeviceStore, type ComputerNode, type HermesClient } from "@hermes/client";
import { DEFAULT_SETTINGS } from "@hermes/protocol";
import type { useApp as realUseApp } from "@vixi/ui/components/app/app-root";
import { useT } from "@vixi/ui/components/i18n/provider";
import { setUiTranslator } from "@vixi/ui/lib/ui-text";

export { PageHeader } from "@vixi/ui/components/app/page-kit";

type AppCtx = ReturnType<typeof realUseApp>;
export interface TeamToast { text: string; kind: string; at: number }

export const HARNESS_NODES: ComputerNode[] = [
  { id: "node_mac", name: "Mac mini", os: "macos", platform: "macos", online: true, last_seen: null, caps: ["terminal", "files", "computer"], computer: true },
  { id: "node_pc", name: "Windows PC", os: "windows", platform: "windows", online: true, last_seen: null, caps: ["terminal", "files"], computer: true },
];

/** The context value: `client` is the harness's fake; everything else answers like a signed-in account with Vixi running. */
export function createTeamApp(client: HermesClient, toasts: TeamToast[] = []) {
  const listeners = new Map<string, Set<(body: unknown) => void>>();
  const devices = new DeviceStore({ nodes: async () => HARNESS_NODES, devices: async () => [] }, { userId: "u_harness", instanceRunning: true });
  void devices.refresh().catch(() => undefined);
  const noop = () => undefined;
  const value = {
    h: null as unknown as AppCtx["h"],
    client,
    user: { id: "u_harness", email: "harness@example.com", name: "Sam", role: "user", createdAt: "2026-01-01T00:00:00Z", hasPassword: true, emailVerified: true },
    instance: { status: "running", lastActiveAt: null, wokeAt: null, image: null, node: null },
    settings: { ...DEFAULT_SETTINGS, reviewMode: "manual" },
    setSettings: noop, ws: "open", credentialQueue: [], openCredential: noop, resolveCredential: noop, payments: [], upsertPayment: noop,
    openSessionId: null, setOpenSessionId: noop, methodsVersion: 0, connectionsVersion: 0, bumpConnections: noop, engine: null,
    refreshEngine: async () => undefined,
    toast: (text: string, kind = "info") => { toasts.push({ text, kind, at: Date.now() }); (window as unknown as { __teamToasts?: TeamToast[] }).__teamToasts = toasts; return toasts.length; },
    dismissToast: noop, openReport: noop, signOut: async () => undefined, billing: null, setBilling: noop, reloadBilling: async () => undefined,
    onEvent: (kind: string, fn: (body: unknown) => void) => {
      let set = listeners.get(kind);
      if (!set) listeners.set(kind, (set = new Set()));
      set.add(fn);
      return () => { set!.delete(fn); };
    },
    setUser: noop, openPassword: noop, wakeError: null, retryWake: async () => undefined, devices,
    onReconnect: () => noop, reconnectNow: noop,
  } as unknown as AppCtx;
  /** Delivers an account event (`swarm.event`, `swarm.ask`, …) to whoever subscribed through `onEvent`. */
  const emit = (kind: string, body: unknown) => { for (const f of listeners.get(kind) ?? []) f(body); };
  return { value, emit, toasts };
}

const Ctx = createContext<AppCtx | null>(null);
export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useApp outside TeamAppProvider (harness)");
  return c;
}
export function useAppOptional(): AppCtx | null { return useContext(Ctx) ?? null; }
export const useAppClient = useApp;
export const useAppInstance = useApp;
export const useAppToast = useApp;
export const useAppPayments = useApp;
export const useAppAccount = useApp;
export function TeamAppProvider({ value, children }: { value: AppCtx; children: ReactNode }) {
  // Plain helpers (errorMessage, relativeTime, ...) read their copy from this translator, as AppRoot sets it.
  setUiTranslator(useT("app.lib"));
  const v = useMemo(() => value, [value]);
  return <Ctx.Provider value={v}>{children}</Ctx.Provider>;
}
/** AppRoot's name, for any module that imports it: the harness mounts TeamAppProvider itself. */
export function AppRoot({ children }: { children: ReactNode }) { return <>{children}</>; }
