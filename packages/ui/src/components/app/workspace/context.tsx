"use client";
import { createContext, useContext, type ReactNode } from "react";
import type { PanelSpec, WorkspaceApi } from "./types";

export const Ctx = createContext<WorkspaceApi | null>(null);

/** Dock-only state the public contract doesn't carry (width, user id for local notes). */
export interface DockState { width: number; setWidth: (w: number) => void; userId: string; updatePanel: (id: string, patch: Partial<PanelSpec>) => void; /** bumps on every focusCall, so focusing the same step twice works */ focusTick: number }
export const DockCtx = createContext<DockState | null>(null);
export function useDock(): DockState {
  const c = useContext(DockCtx);
  if (!c) throw new Error("useDock outside WorkspaceProvider");
  return c;
}

export function useWorkspace(): WorkspaceApi {
  const c = useContext(Ctx);
  if (!c) throw new Error("useWorkspace outside WorkspaceProvider");
  return c;
}


/** The live, interactive browser (tabs, hand-off, cursor) when Vixi has one open in this chat; the browser panel shows it
 *  in place of the replay. The chat page provides it, so the workspace is the one right-hand surface. Changes with every
 *  frame, so only the browser panel reads it. */
export interface LiveBrowser {
  /** The docked live browser while the pane is open, else null (the panel shows the step replay). */
  dock: ReactNode;
  /** Cloud-browser tabs in the pane (closed ones included while they still show). */
  tabs: number;
  /** A turn is running: an open pane with no tab yet is the browser starting ("Opening the browser…"). */
  streaming: boolean;
  /** The panel's tab title while it shows live screens ("Live"), else the browser panel's own. */
  title?: string;
}
export const LiveBrowserCtx = createContext<LiveBrowser | null>(null);
export const useLiveBrowser = (): LiveBrowser | null => useContext(LiveBrowserCtx);

/** The live pane's opener for the tool cards' Watch, kept apart from LiveBrowserCtx: it is stable, so the memo'd tool
 *  groups do not re-render with every screencast frame. Null outside a chat page. */
export const OpenLivePaneCtx = createContext<(() => void) | null>(null);
export const useOpenLivePane = (): (() => void) | null => useContext(OpenLivePaneCtx);

/** Whether the browser panel shows the live dock or the step replay: the live pane while it has tabs, or while a turn
 *  runs and the cloud browser is starting; otherwise the replay, which also carries the user's own browser's frames. */
export function showsLiveDock(live: LiveBrowser | null): boolean {
  return !!live?.dock && (live.tabs > 0 || live.streaming);
}

/** devices-live §E: opens the Live pane focused on a device: by id, else by the tool call's id (the screen that step runs
 *  on), and only last by the name the call used (names are not unique); null = the grid.
 *  Stable (like OpenLivePaneCtx), so memo'd tool groups do not re-render with every frame. Null outside a chat page. */
export type OpenLiveDevice = (target: { id?: string | null; callId?: string | null; name?: string | null } | null) => void;
export const OpenLiveDeviceCtx = createContext<OpenLiveDevice | null>(null);
export const useOpenLiveDevice = (): OpenLiveDevice | null => useContext(OpenLiveDeviceCtx);
/** The chat's default device name (terminal / computer steps without a `node` arg ran there). */
export const DefaultDeviceCtx = createContext<{ name: string; os: string; all?: { name: string; os: string }[] } | null>(null);
