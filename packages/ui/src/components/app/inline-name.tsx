"use client";
// A name you can rename in place (Devices, Computers). Same look and keys as renaming a chat in the sidebar
// (chat/sidebar.tsx): pencil on hover (always on touch), double-click the name, Enter or blur saves, Escape cancels.
import { useEffect, useRef, useState } from "react";
import { cx } from "../ui";
import { renameTarget, saveOptimistic } from "../../lib/inline-name";
import { UiGlyph } from "./chat/tool-icons";

export function InlineName({ name, label, onSave, className }: {
  name: string;
  /** Accessible name of the pencil and the field, e.g. "Rename Work Mac". */
  label: string;
  /** Rejects to roll back (the caller shows the error). */
  onSave: (next: string) => Promise<void>;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(name);
  const [shown, setShown] = useState<string | null>(null); // optimistic name while saving
  const done = useRef(false);
  useEffect(() => { setShown(null); }, [name]);

  const start = () => { done.current = false; setText(shown ?? name); setEditing(true); };
  const commit = () => {
    if (done.current) return; // Enter then blur: once
    done.current = true;
    setEditing(false);
    const next = renameTarget(text, shown ?? name);
    if (next) void saveOptimistic(next, onSave, setShown);
  };
  const cancel = () => { done.current = true; setEditing(false); };

  if (editing) {
    // No <form>: the name sits inside row titles that are <p> elements, where a form is invalid HTML.
    return (
      <input
        autoFocus aria-label={label} value={text} maxLength={80} onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setText(e.target.value)} onBlur={commit} data-testid="inline-name-input"
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); commit(); }
          else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); }
        }}
        className={cx("h-8 w-full min-w-0 max-w-[320px] flex-1 rounded-xl border border-accent bg-surface px-3 text-fs-14 font-normal outline-none shadow-[0_0_0_3px_var(--accent-soft)]", className)}
      />
    );
  }
  return (
    <span className={cx("group/name inline-flex min-w-0 items-center gap-1", className)}>
      <span className="truncate" onDoubleClick={start} data-testid="inline-name">{shown ?? name}</span>
      <button
        type="button" className="inline-flex size-11 -m-2 shrink-0 items-center justify-center rounded-[8px] text-muted transition-[background-color,color,opacity] duration-150 hover:bg-surface-2 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 opacity-100 lg:opacity-0 lg:group-hover/name:opacity-100 lg:focus-visible:opacity-100 lg:[.app-row:hover_&]:opacity-100 lg:[.group-row:hover_&]:opacity-100"
        aria-label={label} title={label} onClick={start} data-testid="inline-name-edit"
      >
        <UiGlyph name="edit" className="size-3.5" />
      </button>
    </span>
  );
}
