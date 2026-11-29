// Multi-window chats (desktop app): which chats are open in which window, and what a click on a row should do.
// The registry itself lives in Rust (apps/desktop/src-tauri/src/chatwin.rs); the UI only mirrors it through Host.windows.
import { useCallback, useEffect, useMemo, useState } from "react";
import { getHost, type Host } from "../platform/host";

/** The chat key a window is registered under: the chat id, plus the helper (`run:member`) for a helper's own window. */
export function windowKey(chat: string, helper?: string | null): string {
  return helper ? `${chat}|${helper}` : chat;
}

/** What a click on a chat row does: a plain click opens it here, ⌘/Ctrl-click or Option-click opens it in a window of its own. */
export function rowClickIntent(e: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean }, windowsSupported: boolean): "here" | "window" {
  return windowsSupported && (e.metaKey || e.ctrlKey || e.altKey) && !e.shiftKey ? "window" : "here";
}

export interface ChatWindows {
  /** This shell can open more windows (desktop app). */
  supported: boolean;
  /** This webview is a secondary window. */
  secondary: boolean;
  /** Chat keys that have a window (any window, this one included) → window label. */
  open: ReadonlyMap<string, string>;
  /** The chat is open in ANOTHER window than this one. */
  elsewhere: (chat: string) => boolean;
  /** Open the chat in a window of its own, or bring forward the one that has it. `null` = a new empty chat. */
  openIn: (chat: string | null, helper?: string | null) => void;
}

const NONE: ReadonlyMap<string, string> = new Map();

export function useChatWindows(): ChatWindows {
  const w = getHost().windows;
  const [open, setOpen] = useState<ReadonlyMap<string, string>>(NONE);
  useEffect(() => w?.onChange(setOpen), [w]);
  const label = w?.label;
  const elsewhere = useCallback((chat: string) => { const l = open.get(chat); return !!l && l !== label; }, [open, label]);
  const openIn = useCallback((chat: string | null, helper?: string | null) => { void w?.open(chat, helper ?? null).catch(() => undefined); }, [w]);
  return useMemo(() => ({ supported: !!w, secondary: !!w?.secondary, open, elsewhere, openIn }), [w, open, elsewhere, openIn]);
}

/** Reports the chat on screen (and its title) to the shell: the native window title, the registry, other windows' sidebars.
 *  A chat another window already shows is focused there; this window then starts a new chat. */
export function reportWindowChat(host: Pick<Host, "windows">, chat: string | null, helper: string | null, title: string | null, onConflict: () => void): void {
  const w = host.windows;
  if (!w) return;
  void w.setChat(chat, helper, title).then((other) => { if (other) onConflict(); }, () => undefined);
}
