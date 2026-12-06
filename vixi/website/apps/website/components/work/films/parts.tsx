/** Shared pieces of the Vixi AI for Work films (on top of the demo kit): quotes, memory trace, audit rows, small cards. */
import type { ReactNode } from "react";
import { Ico } from "@/components/demos/icons";
import { Chip, cx, type ChatStep } from "@/components/demos/kit";
import { pills } from "@/components/demos/scenarios/code-cart";
import { Rows, type ListRow } from "@/components/demos/scenarios/surfaces";
import { IconBadge } from "@/components/demos/scenarios/money-ui";
import { Panel } from "@/components/demos/scenarios/r6-kit";
import { HOLD } from "@/components/demos/scenes/types";

export { pills, HOLD, IconBadge, Panel, Rows };
export { Banner, MemNote, Workbench, type WbView } from "@/components/demos/scenarios/r6-kit";

export const step = (s: [string, string], at: number, done: number): ChatStep => ({ running: s[0], label: s[1], at, done });
export const on = (t: number, at: number, until?: number) => t >= at && (until === undefined || t < until);

/** The exact content being approved: a labelled quote block. */
export function Quote({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mt-2">
      <p className="mb-0.5 text-[11px] font-medium text-(--d-muted)">{label}</p>
      <div className="rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] leading-[18px]">{children}</div>
    </div>
  );
}

/** An email as the approver sees it: To, Subject, body. */
export function MailBody({ to, subject, lines, attach, toLabel, subjectLabel }: { to: string; subject: string; lines: string[]; attach?: string; toLabel: string; subjectLabel: string }) {
  return (
    <div className="mt-2 rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] leading-[18px]">
      <p className="truncate"><span className="text-(--d-muted)">{toLabel} </span>{to}</p>
      <p className="truncate"><span className="text-(--d-muted)">{subjectLabel} </span><b>{subject}</b></p>
      <div className="mt-1.5 space-y-1">{lines.map((l, i) => <p key={i}>{l}</p>)}</div>
      {attach && <p className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-(--d-paper) px-2 py-0.5 text-[11.5px] text-(--d-muted)"><Ico name="file" size={11} />{attach}</p>}
    </div>
  );
}

/** A source chip: the doc an answer came from, with a check when it is a verified answer. */
export function Src({ children, verified }: { children: ReactNode; verified?: boolean }) {
  return (
    <span className="dm-pop inline-flex max-w-full min-w-0 shrink-0 items-center gap-1 rounded-full bg-(--d-iris-soft) px-2 py-0.5 text-[11px] font-medium text-(--d-iris-text)">
      <Ico name={verified ? "check" : "doc"} size={11} stroke={verified ? 2.6 : 1.8} className="shrink-0" /><span className="truncate">{children}</span>
    </span>
  );
}

export type AuditRow = { at: number; icon: string; text: string; who: string; chip?: ReactNode };

/** The audit trail: entries land one by one, newest at the bottom. */
export function AuditList({ t, title, sub, rows, foot }: { t: number; title: string; sub?: string; rows: AuditRow[]; foot?: { at: number; node: ReactNode } }) {
  const list: ListRow[] = rows.map((r, i) => ({ key: String(i), at: r.at, lead: <IconBadge name={r.icon} />, title: r.text, sub: r.who, right: r.chip }));
  return (
    <Panel title={title} sub={sub}>
      <div className="flex h-full min-h-0 flex-col">
        <Rows t={t} rows={list} />
        {foot && t >= foot.at && <div className="dm-land mt-auto shrink-0 pt-2">{foot.node}</div>}
      </div>
    </Panel>
  );
}

/** A small stat tile. */
export function Tile({ label, value, tone = "plain", className }: { label: string; value: ReactNode; tone?: "plain" | "success" | "warn" | "danger"; className?: string }) {
  const c = { plain: "", success: "text-(--d-success-text)", warn: "text-(--d-warn-text)", danger: "text-(--d-danger-text)" }[tone];
  return (
    <div className={cx("dm-rise min-w-0 rounded-[14px] border border-(--d-line) px-3 py-2", className)}>
      <p className="truncate text-[11px] text-(--d-muted)">{label}</p>
      <p className={cx("truncate text-[17px] font-semibold tabular-nums tracking-[-0.02em]", c)}>{value}</p>
    </div>
  );
}

export { Chip };

/** Pending/Done pair of buttons for a held action: the approver denies (the quiet button is "Allow"). */
export { ActButton } from "@/components/demos/kit";
