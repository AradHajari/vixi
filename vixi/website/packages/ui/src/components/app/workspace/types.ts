// Workspace (side panels) contract shared by the chat (components/app/chat/*) and the panels (components/app/workspace/*).
import type { ToolCall } from "@hermes/client";
import type { UiMessage } from "../../../lib/chat";

/** browser: Vixi's live browser view · activity: every step of the chat · files: files in/out of the chat
 *  notes: the user's own scratch notes · web: a page the user pinned (iframe) · tool: one pinned tool result */
export type PanelKind = "browser" | "activity" | "files" | "notes" | "web" | "tool";

export interface PanelSpec {
  id: string;
  kind: PanelKind;
  title: string;
  /** Pinned panels stay across chats and reloads (localStorage, per user). Unpinned ones close with the chat. */
  pinned: boolean;
  /** web panels */
  url?: string;
  /** tool panels: the call to show (looked up in the live feed by id, else the snapshot below) */
  toolCallId?: string;
  snapshot?: ToolCall;
  sessionId?: string | null;
}

/** What the chat feeds the workspace on every render. */
export interface WorkspaceFeed {
  sessionId: string | null;
  messages: UiMessage[];
  streaming: boolean;
}

export interface WorkspaceApi {
  panels: PanelSpec[];
  activeId: string | null;
  /** The dock is visible (desktop: side column; mobile: bottom sheet). */
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  /** Opens (or focuses) a panel of this kind. Browser/activity/files/notes are singletons. */
  show: (kind: PanelKind, opts?: { url?: string; title?: string; focusCallId?: string }) => void;
  /** Browser panel jumps to this call's frame (from a tool card's "Show in browser view"). */
  focusCall: (callId: string) => void;
  focusedCallId: string | null;
  pinTool: (call: ToolCall) => void;
  setPinned: (id: string, pinned: boolean) => void;
  close: (id: string) => void;
  activate: (id: string) => void;
  /** Follow Vixi: open the browser panel automatically when Vixi starts using a browser. */
  follow: boolean;
  setFollow: (v: boolean) => void;
  feed: WorkspaceFeed;
  setFeed: (f: WorkspaceFeed) => void;
}
