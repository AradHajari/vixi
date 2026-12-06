"use client";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "@vixi/ui/lib/cx";

/** Tabs with arrow-key support. Every panel is in the HTML; only the chosen one is shown. */
export function Tabs({ label, items }: { label: string; items: Array<{ name: string; body: ReactNode }> }) {
  const [on, setOn] = useState(0);
  const id = useId();
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKey = (e: KeyboardEvent) => {
    const to = { ArrowRight: on + 1, ArrowLeft: on - 1, Home: 0, End: items.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const n = (to + items.length) % items.length;
    setOn(n);
    tabs.current[n]?.focus();
  };
  return (
    <div className="my-6">
      <div role="tablist" aria-label={label} onKeyDown={onKey} className="flex flex-wrap gap-2">
        {items.map((it, i) => (
          <button
            key={it.name} ref={(el) => { tabs.current[i] = el; }} type="button" role="tab" id={`${id}-t${i}`} aria-controls={`${id}-p${i}`}
            aria-selected={on === i} tabIndex={on === i ? 0 : -1} onClick={() => setOn(i)}
            className={cx("min-h-11 rounded-full px-4 text-[14px] font-medium", on === i ? "bg-ink text-ink-fg" : "bg-mist text-muted hover:text-ink")}
          >{it.name}</button>
        ))}
      </div>
      {items.map((it, i) => <div key={it.name} role="tabpanel" id={`${id}-p${i}`} aria-labelledby={`${id}-t${i}`} hidden={on !== i} className="mt-4">{it.body}</div>)}
    </div>
  );
}
