"use client";
// Notes panel: the user's own markdown notes, for this chat or for all chats, saved in this browser.
import { useEffect, useRef, useState } from "react";
import { Markdown } from "../markdown";
import { useT } from "../../i18n/provider";
import { useDock, useWorkspace } from "./context";
import { Glyph, cx } from "./glyphs";
import { notesKey, wordCount } from "./model";

type Scope = "chat" | "global";

function read(key: string): string {
  try { return window.localStorage.getItem(key) ?? ""; } catch { return ""; }
}
function readScope(userId: string): Scope {
  try { return window.localStorage.getItem(`tavix:notes-scope:${userId}`) === "global" ? "global" : "chat"; } catch { return "chat"; }
}

export function NotesPanel() {
  const t = useT("app.workspace.notes");
  const tc = useT("app.common");
  const { userId } = useDock();
  const w = useWorkspace();
  const [scope, setScopeState] = useState<Scope>(() => readScope(userId));
  const chatId = w.feed.sessionId;
  const effective: Scope = scope === "chat" && !chatId ? "global" : scope;
  const key = notesKey(userId, effective === "global" ? "global" : chatId!);
  // The text always travels with the key it belongs to, so switching chats never saves one chat's notes into another.
  const [doc, setDoc] = useState(() => ({ key, text: read(key) }));
  if (doc.key !== key) setDoc({ key, text: read(key) });
  const text = doc.key === key ? doc.text : read(key);
  const setText = (t: string) => setDoc({ key, text: t });
  const [mode, setMode] = useState<"write" | "preview">("write");
  const [saved, setSaved] = useState<"idle" | "saving" | "saved">("idle");
  const area = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<{ key: string; text: string } | null>(null);
  const write = (d: { key: string; text: string }) => {
    try { if (d.text) window.localStorage.setItem(d.key, d.text); else window.localStorage.removeItem(d.key); return true; } catch { return false; }
  };
  // Switching chats (or unmounting) saves what was still waiting for the debounce.
  useEffect(() => {
    setSaved("idle");
    return () => { if (pending.current) { write(pending.current); pending.current = null; } };
  }, [key]);

  // Autosave 400 ms after the last keystroke.
  useEffect(() => {
    if (read(doc.key) === doc.text) return;
    setSaved("saving");
    pending.current = doc;
    const t = setTimeout(() => {
      pending.current = null;
      setSaved(write(doc) ? "saved" : "idle");
    }, 400);
    return () => clearTimeout(t);
  }, [doc]);

  const setScope = (s: Scope) => {
    setScopeState(s);
    try { window.localStorage.setItem(`tavix:notes-scope:${userId}`, s); } catch { /* ignore */ }
  };
  const words = wordCount(text);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 px-4 pb-3 pt-1">
        <div className="seg min-w-0" role="radiogroup" aria-label={t("notesFor")} style={{ ["--n" as string]: 2, ["--i" as string]: effective === "chat" ? 0 : 1 }}>
          <span className="seg-thumb" aria-hidden />
          <button type="button" role="radio" className="seg-opt disabled:opacity-40" aria-checked={effective === "chat"} disabled={!chatId} onClick={() => setScope("chat")}
            title={chatId ? undefined : t("startChatFirst")}><span className="truncate">{t("thisChat")}</span></button>
          <button type="button" role="radio" className="seg-opt" aria-checked={effective === "global"} onClick={() => setScope("global")}><span className="truncate">{t("allChats")}</span></button>
        </div>
        <span className="flex-1" />
        <div className="seg min-w-0" role="radiogroup" aria-label={t("mode")} style={{ ["--n" as string]: 2, ["--i" as string]: mode === "write" ? 0 : 1 }}>
          <span className="seg-thumb" aria-hidden />
          <button type="button" role="radio" className="seg-opt" aria-checked={mode === "write"} onClick={() => { setMode("write"); requestAnimationFrame(() => area.current?.focus()); }}>{t("write")}</button>
          <button type="button" role="radio" className="seg-opt" aria-checked={mode === "preview"} onClick={() => setMode("preview")}>{t("preview")}</button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        {mode === "write" ? (
          <textarea
            ref={area} value={text} onChange={(e) => setText(e.target.value)} spellCheck
            aria-label={effective === "chat" ? t("areaChat") : t("areaAll")}
            placeholder={t("placeholder")}
            className="ws-notes vx-fade absolute inset-0 size-full resize-none bg-transparent px-5 py-2 text-fs-15 leading-[1.6] text-text max-lg:text-fs-16 placeholder:text-faint-text focus:outline-none"
          />
        ) : (
          <div className="vx-fade absolute inset-0 overflow-auto px-5 py-2">
            {text.trim() ? <Markdown text={text} /> : <p className="text-fs-14 text-muted">{t("nothingToPreview")}</p>}
          </div>
        )}
      </div>
      <div className="flex h-9 shrink-0 items-center gap-2 px-5 text-fs-12 text-faint-text">
        <span className="tabular-nums">{t("words", { count: words })}</span>
        <span className="flex-1" />
        <span className={cx("inline-flex items-center gap-1 transition-opacity duration-200", saved === "idle" ? "opacity-0" : "opacity-100")} aria-live="polite">
          {saved === "saved" && <Glyph name="check" size={12} className="vx-pop text-success" />}
          {saved === "saving" ? tc("saving") : saved === "saved" ? t("savedHere") : ""}
        </span>
      </div>
    </div>
  );
}
