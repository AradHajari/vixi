// Chat notification settings on the client (docs/NOTIFICATIONS.md): one store per signed-in client, loaded once,
// reloaded when another screen changes them (`settings.notify`, app-root), and read by Settings, the chat / workspace /
// project menus and the desktop shells' own local notices. The rules themselves are @hermes/protocol notify.ts.
import type { HermesClient } from "@hermes/client";
import { applyNotifyPatch, DEFAULT_NOTIFY_PREFS, notifyAllowed, notifyScopeOn, type NotifyEvent, type NotifyPrefPatch, type NotifyPrefs, type NotifyTarget } from "@hermes/protocol";
import { useEffect, useState } from "react";

export type ClientNotifyPrefs = NotifyPrefs & { projectChats?: Record<string, string> };
type Api = Pick<HermesClient, "notifyPrefs" | "setNotifyPref">;

export class NotifyPrefsStore {
  prefs: ClientNotifyPrefs | null = null;
  private subs = new Set<(p: ClientNotifyPrefs | null) => void>();
  private loading: Promise<void> | null = null;
  constructor(private api: Api) {}

  /** Loads (or reloads) from the server; concurrent calls share one request. */
  load(): Promise<void> {
    this.loading ??= this.api.notifyPrefs().then((p) => { this.put(p); }, () => undefined).finally(() => { this.loading = null; });
    return this.loading;
  }
  /** Applies one change now (optimistic), then the server's answer; a refusal restores the previous prefs and throws. */
  async set(patch: NotifyPrefPatch): Promise<void> {
    const before = this.prefs;
    const cur = before ?? { ...DEFAULT_NOTIFY_PREFS };
    this.put({ ...applyNotifyPatch(cur, patch), projectChats: cur.projectChats });
    try {
      const next = await this.api.setNotifyPref(patch);
      this.put({ ...next, projectChats: this.prefs?.projectChats ?? cur.projectChats });
      // A project override can make new chats matter to the local resolver: their membership comes with a reload.
      if (patch.scope === "project") void this.load();
    } catch (e) { this.put(before); throw e; }
  }
  subscribe(fn: (p: ClientNotifyPrefs | null) => void): () => void { this.subs.add(fn); return () => { this.subs.delete(fn); }; }
  private put(p: ClientNotifyPrefs | null) { this.prefs = p; for (const f of this.subs) f(p); }

  /** The project of a chat, when a project override could matter for it. */
  projectOf(sessionId: string): string | null { return this.prefs?.projectChats?.[sessionId] ?? null; }
  /** Whether a local notice for `event` in this chat may show (unknown prefs = defaults: notify). */
  allowed(event: NotifyEvent, t: NotifyTarget): boolean {
    return notifyAllowed(this.prefs, event, { ...t, projectId: t.projectId ?? (t.sessionId ? this.projectOf(t.sessionId) : null) });
  }
}

const stores = new WeakMap<object, NotifyPrefsStore>();
/** The store of this client (one per signed-in client object). */
export function notifyPrefsStore(client: Api): NotifyPrefsStore {
  let s = stores.get(client);
  if (!s) { s = new NotifyPrefsStore(client); stores.set(client, s); }
  return s;
}

/** The prefs for a view (null while loading); loads them on first use. */
export function useNotifyPrefs(client: Api): { prefs: ClientNotifyPrefs | null; store: NotifyPrefsStore } {
  const store = notifyPrefsStore(client);
  const [prefs, setPrefs] = useState<ClientNotifyPrefs | null>(store.prefs);
  useEffect(() => {
    const off = store.subscribe(setPrefs);
    setPrefs(store.prefs);
    if (!store.prefs) void store.load();
    return off;
  }, [store]);
  return { prefs, store };
}

/** One scope's switch for a menu item: effective state and the toggle (an explicit override of the opposite). */
export function scopeToggle(prefs: ClientNotifyPrefs | null, scope: "workspace" | "project" | "chat", t: NotifyTarget): { on: boolean; next: NotifyPrefPatch } {
  const { on } = notifyScopeOn(prefs, t);
  const id = (scope === "chat" ? t.sessionId : scope === "project" ? t.projectId : t.workspaceId) ?? "";
  return { on, next: { scope, id, on: !on } };
}
