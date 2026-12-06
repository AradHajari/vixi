/** Building blocks for the hero reel's result cards: one calm card per feature, readable at a glance. */
import type { ReactNode } from "react";
import { AppTile, Ico, type AppKey } from "../icons";
import { useT } from "@vixi/ui/components/i18n/provider";
import { ActButton, Chip, Spinner, cx } from "../kit";

export function RCard({ app, kicker, title, sub, children, className }: { app: AppKey; kicker: string; title: ReactNode; sub?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cx("rounded-[20px] border border-(--d-line) bg-(--d-paper) p-4 shadow-[var(--d-raise)]", className)}>
      <div className="flex items-center gap-3">
        <AppTile app={app} size={34} />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="text-[12px] text-(--d-muted)">{kicker}</p>
          <p className="truncate text-[15px] font-semibold tracking-[-0.01em] sm:text-[16.5px]">{title}</p>
        </div>
      </div>
      {sub && <p className="mt-3 text-[13.5px] leading-[20px] text-(--d-ink) sm:text-[14.5px] sm:leading-[21px]">{sub}</p>}
      {children}
    </div>
  );
}

/** A label/value list inside a result card. */
export function RRows({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="mt-3 divide-y divide-(--d-line) rounded-[14px] bg-(--d-mist) px-3 text-[13px] sm:text-[13.5px]">
      {rows.map(([k, v]) => (
        <div key={k} className="flex items-center justify-between gap-3 py-2"><dt className="shrink-0 text-(--d-muted)">{k}</dt><dd className="min-w-0 truncate text-end font-medium tabular-nums">{v}</dd></div>
      ))}
    </dl>
  );
}

/** The closing status line of a result card; it settles in shortly after the card lands. */
export function RDone({ dt, at = 700, children, tone = "success" }: { dt: number; at?: number; children: ReactNode; tone?: "success" | "iris" }) {
  return (
    <p className={cx("mt-3 flex min-h-[22px] items-center gap-1.5 text-[13px] font-medium dm-t", dt >= at ? "opacity-100" : "opacity-0", tone === "success" ? "text-(--d-success-text)" : "text-(--d-iris)")}>
      <Ico name="check" size={14} stroke={2.6} />{children}
    </p>
  );
}

export function RChips({ children }: { children: ReactNode }) {
  return <div className="mt-3 flex flex-wrap gap-1.5">{children}</div>;
}

export { Chip };

/** When the reel's scripted tap lands, in ms after the result card (the card is read first, then the tap). */
export const REEL_ACT = { at: 1100 } as const;

/**
 * The action under a reel result: the buttons it would really have (Not now · Send), a cursor-free hover and press
 * on the green one, then the result line in the same slot ("Sent to Ruth ✓"). `pending` adds a short in-between
 * state (e.g. "Confirming on your phone…" for a payment).
 */
export function RAction({ dt, label, done, deny, note, pending, at = REEL_ACT.at }: {
  dt: number; label: ReactNode; done: ReactNode; deny?: ReactNode; note?: ReactNode; pending?: { label: ReactNode; ms: number }; at?: number;
}) {
  const tr = useT("demos.ui");
  const doneAt = at + (pending?.ms ?? 0);
  const phase = dt < at ? "ask" : dt < doneAt ? "pending" : "done";
  return (
    <div className="dm-stack mt-3.5 min-h-10">
      <div className={cx("grid grid-cols-[1fr_1.5fr] gap-2", phase !== "ask" && "is-gone")}>
        <ActButton t={dt} tone="two" className="h-10 text-[14px]">{deny ?? tr("notNow")}</ActButton>
        <ActButton t={dt} at={at} className="h-10 text-[14px]">{label}</ActButton>
      </div>
      {pending && (
        <p className={cx("flex h-10 items-center gap-2 text-[13.5px] font-medium text-(--d-muted)", phase !== "pending" && "is-off")}>
          <Spinner size={13} />{pending.label}
        </p>
      )}
      <p className={cx("flex h-10 items-center gap-1.5 text-[13.5px] font-medium text-(--d-success-text)", phase !== "done" && "is-off")}>
        <Ico name="check" size={14} stroke={2.6} className="shrink-0" /><span className="truncate">{done}</span>
        {note && <span className="ms-auto shrink-0 text-[12.5px] font-normal text-(--d-muted)">{note}</span>}
      </p>
    </div>
  );
}
