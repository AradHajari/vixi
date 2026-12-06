"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Glyph } from "@/components/work/visuals";
import { cx } from "@vixi/ui/lib/cx";

type Team = { id: string; name: string; line: string; items: Array<{ title: string; body: string; mem: string }> };

/** The "examples by team" strip: one tab per team, each with its three real jobs. All panels stay in the DOM. */
export function EntExamples({ teams, label }: { teams: Team[]; label: string }) {
  const [on, setOn] = useState(0);
  const id = useId();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const move = (e: KeyboardEvent, i: number) => {
    const n = teams.length;
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const next = e.key === (rtl ? "ArrowLeft" : "ArrowRight") ? (i + 1) % n : e.key === (rtl ? "ArrowRight" : "ArrowLeft") ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    setOn(next);
    refs.current[next]?.focus();
  };
  return (
    <div data-ent-examples>
      <div role="tablist" aria-label={label} className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 sm:mx-0 sm:justify-center sm:px-0">
        <div className="flex w-max gap-1 rounded-full bg-paper p-1 ring-1 ring-line">
          {teams.map((t, i) => (
            <button key={t.id} ref={(el) => { refs.current[i] = el; }} type="button" role="tab" id={`${id}-t${i}`} aria-controls={`${id}-p${i}`} aria-selected={on === i} tabIndex={on === i ? 0 : -1}
              onClick={() => setOn(i)} onKeyDown={(e) => move(e, i)}
              className={cx("h-11 shrink-0 rounded-full px-4 text-[14.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 sm:h-9", on === i ? "bg-ink text-paper" : "text-muted hover:text-ink")}>{t.name}</button>
          ))}
        </div>
      </div>
      {teams.map((t, i) => (
        <div key={t.id} role="tabpanel" id={`${id}-p${i}`} aria-labelledby={`${id}-t${i}`} hidden={on !== i} className="mt-6">
          <p className="mx-auto max-w-[560px] text-center text-[17px] leading-snug text-muted">{t.line}</p>
          <ul className="mt-6 grid gap-3 md:grid-cols-3">
            {t.items.map((it) => (
              <li key={it.title} className="flex flex-col rounded-[22px] bg-paper p-5 ring-1 ring-line">
                <h3 className="text-[17px] font-semibold leading-tight tracking-[-0.014em] text-ink">{it.title}</h3>
                <p className="mt-2 text-[15px] leading-snug text-muted">{it.body}</p>
                <p className="mt-auto flex items-start gap-2 pt-4 text-[13.5px] font-medium leading-snug text-accent-strong">
                  <Glyph name="bookmark" className="mt-px size-3.5 shrink-0" /><span>{it.mem}</span>
                </p>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
