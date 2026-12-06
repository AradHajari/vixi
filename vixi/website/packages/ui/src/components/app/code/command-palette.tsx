"use client";
// Command palette: fuzzy search over projects, chats, files, branches and actions; shortcuts shown inline.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useT } from "../../i18n/provider";
import { Icon } from "../icons";
import { fuzzy } from "./logic";
import "./code.css";

export interface PaletteItem { id: string; group: "action" | "page" | "project" | "chat" | "file" | "branch"; label: string; hint?: string; icon: string; shortcut?: string; run: () => void }
const GROUP_ORDER = ["action", "page", "project", "chat", "branch", "file"] as const;

function Marked({ text, idx }: { text: string; idx: number[] }): ReactNode {
  if (!idx.length) return text;
  const set = new Set(idx);
  return Array.from(text).map((c, i) => (set.has(i) ? <mark key={i}>{c}</mark> : c));
}

export function CommandPalette({ open, onClose, items, onQuery, heads, placeholder }: {
  open: boolean; onClose: () => void; items: PaletteItem[]; onQuery?: (q: string) => void;
  /** From the app-wide palette: its page group's heading, and a placeholder that promises no files or branches. */
  heads?: Partial<Record<PaletteItem["group"], string>>; placeholder?: string;
}) {
  const t = useT("app.code.palette");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  // Closing gives the cursor back to where it was (the message box, a list row), not to nowhere.
  const back = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) { back.current = document.activeElement as HTMLElement | null; setQ(""); setSel(0); setTimeout(() => input.current?.focus(), 0); return; }
    const el = back.current;
    back.current = null;
    if (el?.isConnected && document.activeElement === document.body) el.focus({ preventScroll: true });
  }, [open]);
  const results = useMemo(() => {
    const scored = items.map((it) => ({ it, m: fuzzy(q, it.label) })).filter((x): x is { it: PaletteItem; m: { score: number; idx: number[] } } => !!x.m);
    scored.sort((a, b) => (q ? a.m.score - b.m.score : GROUP_ORDER.indexOf(a.it.group) - GROUP_ORDER.indexOf(b.it.group)));
    return (q ? scored : scored.filter((x) => x.it.group !== "file")).slice(0, 40);
  }, [items, q]);
  useEffect(() => setSel(0), [q]);
  if (!open) return null;
  const go = (i: number) => { const r = results[i]; if (r) { onClose(); r.it.run(); } };
  let lastGroup = "";
  return (
    <div className="cp-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="cp" role="dialog" aria-modal="true" aria-label={t("title")}>
        <input ref={input} className="cp-in" value={q} onChange={(e) => { setQ(e.target.value); onQuery?.(e.target.value); }} placeholder={placeholder ?? t("placeholder")} aria-label={placeholder ?? t("placeholder")} role="combobox" aria-expanded aria-controls="cp-list" aria-activedescendant={results[sel] ? `cp-${results[sel].it.id}` : undefined}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, results.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
            else if (e.key === "Enter") { e.preventDefault(); go(sel); } else if (e.key === "Escape") { e.preventDefault(); onClose(); }
          }} />
        <div className="cp-list" id="cp-list" role="listbox">
          {!results.length && <p className="cp-none">{t("none", { q })}</p>}
          {results.map(({ it, m }, i) => {
            const head = it.group !== lastGroup ? (lastGroup = it.group, <div className="cp-grp" role="presentation">{heads?.[it.group] ?? t(`group.${it.group}`)}</div>) : null;
            return (
              <div key={it.id} role="presentation">
                {head}
                <button id={`cp-${it.id}`} role="option" aria-selected={i === sel} className="cp-item" onMouseMove={() => setSel(i)} onClick={() => go(i)}>
                  <Icon name={it.icon} /><span className="cp-l"><Marked text={it.label} idx={m.idx} /></span>{it.hint && <span className="cp-s">{it.hint}</span>}{it.shortcut && <span className="kbd">{it.shortcut}</span>}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Default shortcut table (rebindable by the host): shown inline in the palette and in menus. */
export const SHORTCUTS = { palette: "mod+k", newChat: "mod+shift+o", git: "mod+shift+g", files: "mod+shift+e", togglePanel: "mod+b", commit: "mod+enter", nextFile: "n", prevFile: "p", split: "s" } as const;
export function matchShortcut(e: KeyboardEvent, combo: string): boolean {
  const parts = combo.split("+"), key = parts[parts.length - 1];
  const mod = parts.includes("mod"), shift = parts.includes("shift");
  return (e.metaKey || e.ctrlKey) === mod && e.shiftKey === shift && !e.altKey && e.key.toLowerCase() === key;
}
