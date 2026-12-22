import type { ReactNode } from "react";

import { cx } from "../../ui/cx";
import { useT } from "../../ui/i18n/provider";
import { AppTile, Ico, type IconName } from "./icons";
import { AppWindow, Chip, type ChipTone, Spinner } from "./kit";

export interface ListRow {
  key: string;
  lead: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  chip?: { at: number; tone: ChipTone; text: string };
  /** Highlighted while the agent reads it. */
  litAt?: [number, number];
  /** Outlined from here on. */
  pickAt?: number;
}

export function Rows({ t, rows }: { t: number; rows: ListRow[] }) {
  return (
    <ul className="flex flex-col gap-1.5 @3xl:gap-2">
      {rows.map((row) => {
        const picked = row.pickAt !== undefined && t >= row.pickAt;
        const lit = row.litAt !== undefined && t >= row.litAt[0] && t < row.litAt[1];
        return (
          <li
            key={row.key}
            className={cx(
              "dm-t flex items-center gap-3 rounded-[14px] border px-3 py-2 @3xl:py-2.5",
              picked
                ? "dm-sel border-transparent bg-(--d-cloud)"
                : lit
                  ? "border-transparent bg-(--d-iris-soft)"
                  : "border-(--d-line)",
            )}
          >
            {row.lead}
            <div className="min-w-0 flex-1 leading-tight">
              <p className="truncate text-[13px] font-semibold @3xl:text-[13.5px]">{row.title}</p>
              {row.sub && (
                <p className="mt-0.5 truncate text-[11.5px] text-(--d-muted)">{row.sub}</p>
              )}
            </div>
            {row.chip && (
              <span className={cx("dm-t shrink-0", t >= row.chip.at ? "opacity-100" : "opacity-0")}>
                <Chip tone={row.chip.tone}>{row.chip.text}</Chip>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Your own Chrome, with the agent named on the tab it is working in. */
export function BrowserWindow({
  url,
  agent,
  done,
  children,
}: {
  url: string;
  agent: string;
  done: boolean;
  children: ReactNode;
}) {
  return (
    <div className="dm-surface flex h-full flex-col bg-(--d-paper)">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-(--d-line) px-3">
        <span className="flex gap-1" aria-hidden>
          {[0, 1, 2].map((i) => (
            <span key={i} className="size-2 rounded-full bg-(--d-line)" />
          ))}
        </span>
        <div className="mx-auto flex h-7 min-w-0 max-w-[340px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-(--d-mist) px-3 text-[11.5px] text-(--d-muted)">
          <Ico name="lock" size={11} />
          <span className="truncate">{url}</span>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-(--d-iris-soft) px-2 py-0.5 text-[10.5px] font-medium text-(--d-iris-text)">
          {done ? <Ico name="check" size={10} stroke={2.6} /> : <Spinner size={9} />}
          {agent}
        </span>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">{children}</div>
    </div>
  );
}

export type DiffLine = readonly ["+" | "-" | " ", string];

export function DiffLines({ lines }: { lines: ReadonlyArray<DiffLine> }) {
  return (
    <pre className="overflow-hidden py-1.5 font-mono text-[10.5px] leading-[18px] @3xl:text-[11.5px] @3xl:leading-[20px]">
      {lines.map(([kind, text]) => (
        <span
          key={kind + text}
          className={cx(
            "block overflow-hidden text-ellipsis whitespace-pre px-3",
            kind === "+"
              ? "bg-(--d-success-soft) text-(--d-success-text)"
              : kind === "-"
                ? "bg-(--d-danger-soft) text-(--d-danger-text)"
                : "text-(--d-muted)",
          )}
        >
          {kind === "-" ? "−" : kind} {text}
        </span>
      ))}
    </pre>
  );
}

export const DiffCount = ({ add, del }: { add: number; del: number }) => (
  <span className="shrink-0 whitespace-nowrap font-mono">
    <span className="text-(--d-success-text)">+{add}</span>{" "}
    <span className="text-(--d-danger-text)">−{del}</span>
  </span>
);

export function DiffSheet({
  file,
  add,
  del,
  lines,
}: {
  file: string;
  add: number;
  del: number;
  lines: ReadonlyArray<DiffLine>;
}) {
  return (
    <>
      <div className="flex items-center gap-2 border-b border-(--d-line) px-3 py-2 text-[12px]">
        <Ico name="file" size={14} className="shrink-0 text-(--d-muted)" />
        <span className="min-w-0 flex-1 truncate font-mono font-medium">{file}</span>
        <DiffCount add={add} del={del} />
      </div>
      <DiffLines lines={lines} />
    </>
  );
}

/** Checks run, then pass; from `mergedAt` it shows as merged. */
export function PullRequestSheet({
  t,
  title,
  number,
  branch,
  meta,
  checksAt,
  mergedAt,
  chip,
}: {
  t: number;
  title: string;
  number: number;
  branch: string;
  meta: ReactNode;
  checksAt: number;
  mergedAt: number;
  chip: ReactNode;
}) {
  const tr = useT("demos.pr");
  const merged = t >= mergedAt;
  return (
    <div className="p-3.5">
      <div className="flex items-start gap-2.5">
        <span
          className={cx(
            "dm-t mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full",
            merged
              ? "bg-(--d-iris-soft) text-(--d-iris-text)"
              : "bg-(--d-success-soft) text-(--d-success-text)",
          )}
        >
          <Ico name="pr" size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-semibold">
            {title} <span className="font-normal text-(--d-muted)">#{number}</span>
          </p>
          <p className="truncate text-[11.5px] text-(--d-muted)">
            {branch} → main · {meta}
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {t >= checksAt ? (
          <Chip tone="success">
            <Ico name="check" size={11} stroke={2.6} />
            {tr("checksPassed")}
          </Chip>
        ) : (
          <Chip>
            <Spinner size={10} />
            {tr("checksRunning")}
          </Chip>
        )}
        {merged ? (
          <Chip tone="iris" className="dm-pop">
            <Ico name="check" size={11} stroke={2.6} />
            {tr("merged")}
          </Chip>
        ) : (
          chip
        )}
      </div>
    </div>
  );
}

export interface MemoryItem {
  icon: IconName;
  label: string;
  value: string;
  /** Outlined once an agent uses it. */
  usedAt?: number;
  /** Added to the list while the film plays. */
  savedAt?: number;
}

export function MemoryList({ t, items }: { t: number; items: MemoryItem[] }) {
  const tr = useT("demos.memoryList");
  return (
    <AppWindow app="memory" title={tr("title")}>
      <ul className="flex h-full flex-col gap-1.5 overflow-hidden p-2 @3xl:gap-2 @3xl:p-3">
        {items
          .filter((item) => item.savedAt === undefined || t >= item.savedAt)
          .map((item) => {
            const isNew = item.savedAt !== undefined;
            const lit = isNew || (item.usedAt !== undefined && t >= item.usedAt);
            return (
              <li
                key={item.label}
                className={cx(
                  "dm-t flex items-center gap-2 rounded-xl px-2.5 py-2 @3xl:py-2.5",
                  isNew && "dm-land",
                  lit ? "dm-sel bg-(--d-cloud)" : "bg-(--d-mist)",
                )}
              >
                <Ico
                  name={item.icon}
                  size={15}
                  className={cx("dm-t shrink-0", lit ? "text-(--d-iris)" : "text-(--d-muted)")}
                />
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="truncate text-[11px] text-(--d-muted) @3xl:text-[11.5px]">
                    {item.label}
                    {isNew && <span className="text-(--d-iris-text)"> · {tr("saved")}</span>}
                  </p>
                  <p className="truncate text-[12px] font-semibold @3xl:text-[13px]">
                    {item.value}
                  </p>
                </div>
                <span className="hidden gap-1.5 text-(--d-muted) @3xl:flex">
                  <Ico name="pen" size={13} />
                  <Ico name="trash" size={13} />
                </span>
              </li>
            );
          })}
        <li className="mt-auto hidden px-1 pt-1 text-[11.5px] leading-snug text-(--d-muted) @3xl:block">
          <Ico name="eye" size={12} className="me-1 inline align-[-2px]" />
          {tr("note")}
        </li>
      </ul>
    </AppWindow>
  );
}

/** A result that lands on a surface: saved, downloaded, posted. */
export function Landed({
  title,
  sub,
  icon,
}: {
  title: ReactNode;
  sub: ReactNode;
  icon: ReactNode;
}) {
  return (
    <div className="dm-land flex items-center gap-3 rounded-[14px] border border-(--d-line) bg-(--d-paper) px-3 py-2.5 shadow-[var(--d-raise)]">
      {icon}
      <div className="min-w-0 flex-1 leading-tight">
        <p className="truncate text-[13px] font-semibold">{title}</p>
        <p className="truncate text-[11.5px] text-(--d-muted)">{sub}</p>
      </div>
      <Ico name="check" size={16} stroke={2.6} className="text-(--d-success-text)" />
    </div>
  );
}

export const FileTile = ({ kind }: { kind: string }) => (
  <span className="inline-flex h-8 w-7 shrink-0 items-center justify-center rounded-[5px] bg-(--d-success-soft) text-[8.5px] font-bold text-(--d-success-text)">
    {kind}
  </span>
);

export { AppTile };
