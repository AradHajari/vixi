/**
 * Small building blocks for the education demos (scenarios/edu-*). They sit on top of the shared kit (kit.tsx), which
 * they import and never change: a green Approve button with press feedback, a follow-up bubble from the user, a quote
 * from the user's own course material, a flush surface header, a segmented view switch and file rows.
 */
import type { ReactNode } from "react";
import { AppTile, Ico, type AppKey } from "./icons";
import { cx } from "./kit";

export const on = (t: number, at?: number, until?: number) => (at === undefined || t >= at) && (until === undefined || t < until);

/** The green action button. It presses for 420 ms before `at`, then turns into a calm "done" label. */
export function GoButton({ t, at, label, done, className }: { t: number; at: number; label: string; done: string; className?: string }) {
  if (t >= at) {
    return (
      <span className={cx("dm-fade inline-flex h-8 items-center justify-center gap-1.5 rounded-full bg-(--d-success-soft) px-3.5 text-[13px] font-medium text-(--d-success-text)", className)}>
        <Ico name="check" size={13} stroke={2.4} />{done}
      </span>
    );
  }
  return (
    <span className={cx("edu-go inline-flex h-8 items-center justify-center rounded-full px-3.5 text-[13px] font-medium dm-t", t >= at - 420 && "edu-press", className)}>{label}</span>
  );
}

/** A later message from the user in the same thread (a quiz answer, a reply to Vixi). */
export function YouSay({ children }: { children: ReactNode }) {
  return (
    <div className="flex justify-end">
      <p dir="auto" className="max-w-[86%] rounded-[20px] rounded-ee-[6px] bg-(--d-ink) px-3.5 py-2 text-[14px] leading-[20px] text-(--d-on-ink)">{children}</p>
    </div>
  );
}

/** A quote from the user's own material, with where it comes from. */
export function SourceQuote({ source, children, className }: { source: string; children: ReactNode; className?: string }) {
  return (
    <figure className={cx("rounded-[14px] border border-(--d-line) bg-(--d-cloud) px-3 py-2.5", className)}>
      <blockquote className="border-s-2 border-(--d-iris) ps-2.5 text-[13px] leading-[19px]">{children}</blockquote>
      <figcaption className="mt-1.5 flex items-center gap-1 ps-3 text-[11.5px] text-(--d-muted)"><Ico name="file" size={11} />{source}</figcaption>
    </figure>
  );
}

/** A flush app header for the right pane (no inset card): app tile, title, sub and an optional right slot. */
export function SurfaceBar({ app, title, sub, right }: { app: AppKey; title: ReactNode; sub?: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-(--d-line) bg-(--d-paper) px-4">
      <AppTile app={app} size={24} />
      <div className="min-w-0 flex-1 leading-tight">
        <p className="truncate text-[13px] font-semibold">{title}</p>
        {sub && <p className="truncate text-[11px] text-(--d-muted)">{sub}</p>}
      </div>
      {right}
    </div>
  );
}

/** A segmented control whose thumb glides to the active item. */
export function Seg({ items, active, className }: { items: string[]; active: number; className?: string }) {
  const n = items.length;
  return (
    <span className={cx("relative inline-grid shrink-0 rounded-full bg-(--d-mist) p-0.5 text-[11.5px] font-medium", className)} style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
      {/* the thumb glides toward the inline end: negative in RTL (the grid flows right to left there) */}
      <span aria-hidden className="edu-seg-thumb absolute inset-y-0.5 start-0.5 rounded-full bg-(--d-paper) shadow-[var(--d-raise)] rtl:[--seg-dir:-1]" style={{ width: `calc((100% - 4px) / ${n})`, transform: `translateX(calc(${active * 100}% * var(--seg-dir, 1)))` }} />
      {items.map((it, i) => (
        <span key={it} className={cx("relative z-10 whitespace-nowrap px-2.5 py-1 text-center dm-t", i === active ? "text-(--d-ink)" : "text-(--d-muted)")}>{it}</span>
      ))}
    </span>
  );
}

/** Views that crossfade in place (all mounted, so nothing jumps). */
export function View({ on: shown, children, className }: { on: boolean; children: ReactNode; className?: string }) {
  return <div className={cx("edu-view", className)} data-on={shown}>{children}</div>;
}

/** A small PDF file tile. */
export function PdfMark({ size = 30 }: { size?: number }) {
  return (
    <span aria-hidden className="inline-flex shrink-0 items-center justify-center rounded-[5px] bg-(--d-danger-soft) font-bold text-(--d-danger-text)" style={{ width: size * 0.84, height: size, fontSize: size * 0.28 }}>PDF</span>
  );
}

export function FileRow({ name, meta, className }: { name: string; meta: string; className?: string }) {
  return (
    <div className={cx("flex items-center gap-2.5 rounded-xl border border-(--d-line) bg-(--d-paper) px-2.5 py-2", className)}>
      <PdfMark size={28} />
      <div className="min-w-0 flex-1 leading-tight">
        <p className="truncate text-[12.5px] font-semibold">{name}</p>
        <p className="truncate text-[11px] text-(--d-muted)">{meta}</p>
      </div>
    </div>
  );
}

/** A compact card for the chat thread with a title row, optional rows and a green action. */
export function ActionCard({ icon, title, sub, rows, action, children }: {
  icon: ReactNode; title: ReactNode; sub?: ReactNode; rows?: Array<[string, ReactNode]>; action?: ReactNode; children?: ReactNode;
}) {
  return (
    <div className="rounded-[18px] border border-(--d-line) bg-(--d-paper) p-3 shadow-[var(--d-raise)]">
      <div className="flex items-center gap-2.5">
        {icon}
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-[13px] font-semibold">{title}</p>
          {sub && <p className="truncate text-[11.5px] text-(--d-muted)">{sub}</p>}
        </div>
      </div>
      {children}
      {rows && (
        <dl className="mt-2 divide-y divide-(--d-line) text-[12.5px]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-3 py-1.5"><dt className="shrink-0 text-(--d-muted)">{k}</dt><dd className="min-w-0 truncate text-end font-medium tabular-nums">{v}</dd></div>
          ))}
        </dl>
      )}
      {action && <div className="mt-2.5 flex justify-end">{action}</div>}
    </div>
  );
}
