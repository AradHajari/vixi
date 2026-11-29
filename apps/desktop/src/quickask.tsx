/** The Quick Ask panel (global shortcut): one line on the composer's paper. Enter (or the send circle) hands the text to the main window, Esc closes. The text never travels in a URL. */
import { useEffect, useRef, useState } from "react";
import { VixiMark } from "@vixi/ui/components/brand/logo";
import { useT } from "@vixi/ui/components/i18n/provider";
import type { Ipc } from "./ipc";

export const QUICK_ASK_MAX = 4000;
/** Trim and cap like the Mac panel: blank input sends nothing. */
export function normalizeQuickAsk(text: string): string | null {
  const t = text.trim().slice(0, QUICK_ASK_MAX);
  return t ? t : null;
}

export function QuickAsk({ ipc }: { ipc: Ipc }) {
  const [text, setText] = useState("");
  const [shown, setShown] = useState(0); // each time the panel is shown again: clear, refocus, replay the fade
  const ref = useRef<HTMLInputElement>(null);
  const t = useT("app.desktop.quickAsk");
  useEffect(() => {
    const off = ipc.listen("quickask-shown", () => { setText(""); setShown((n) => n + 1); });
    return () => { void off.then((u) => u()); };
  }, [ipc]);
  useEffect(() => { ref.current?.focus(); }, [shown]);
  const ready = normalizeQuickAsk(text) !== null;
  const submit = () => { const t = normalizeQuickAsk(text); if (t) { setText(""); void ipc.invoke("quickask_submit", { text: t }); } };
  return (
    <div key={shown} className="qa vx-fade" data-testid="quickask" data-tauri-drag-region>
      <VixiMark size={22} />
      <input ref={ref} value={text} dir="auto" placeholder={t("placeholder")} aria-label={t("label")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) submit(); else if (e.key === "Escape") void ipc.invoke("quickask_hide"); }}
        className="qa-input" />
      <div className="qa-hints" aria-hidden="true">
        <span className="qa-hint" data-on={ready}><kbd className="kbd">↵</kbd>{t("send")}</span>
        <span className="qa-hint"><kbd className="kbd">esc</kbd>{t("close")}</span>
      </div>
      <button type="button" className="send-circle" data-ready={ready} disabled={!ready} aria-label={t("send")} onClick={submit} data-testid="quickask-send">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" /></svg>
      </button>
    </div>
  );
}
