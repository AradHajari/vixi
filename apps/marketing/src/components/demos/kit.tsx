import { createContext, type CSSProperties, type ReactNode, useContext, useState } from "react";

import { Mascot } from "../../ui/brand/mascot";
import type { MascotPose } from "../../ui/brand/poses";
import { cx } from "../../ui/cx";
import { useT } from "../../ui/i18n/provider";
import { ChatScroll } from "./chat-scroll";
import { engage } from "./hooks";
import { AppTile, type DemoApp, Ico, type IconName } from "./icons";
import { streamed, typed, typedEnd } from "./timeline";

/** Vixi beside a demo's title. Poses fill only part of their square, so it renders larger than `size`. */
export function Figure({
  pose,
  size = 30,
  className,
}: {
  pose: MascotPose;
  size?: number;
  className?: string;
}) {
  return (
    <Mascot
      pose={pose}
      size={Math.round(size * 1.6)}
      alt=""
      className={cx("shrink-0", className)}
    />
  );
}

export function Spinner({ size = 12, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      className={cx("dm-spin", className)}
      aria-hidden
    >
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeOpacity=".22"
        strokeWidth="2"
      />
      <path
        d="M8 2a6 6 0 0 1 6 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

const CHIP_TONES = {
  plain: "bg-(--d-mist) text-(--d-muted) border-(--d-line)",
  iris: "bg-(--d-iris-soft) text-(--d-iris-text) border-transparent",
  success: "bg-(--d-success-soft) text-(--d-success-text) border-transparent",
  warn: "bg-[color-mix(in_oklab,#f5a524_14%,transparent)] text-(--d-warn-text) border-transparent",
  danger: "bg-(--d-danger-soft) text-(--d-danger-text) border-transparent",
} as const;
export type ChipTone = keyof typeof CHIP_TONES;

export function Chip({
  children,
  tone = "plain",
  className,
  style,
}: {
  children: ReactNode;
  tone?: ChipTone;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <span
      className={cx(
        "inline-flex max-w-full items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-medium leading-[18px]",
        CHIP_TONES[tone],
        className,
      )}
      style={style}
    >
      {children}
    </span>
  );
}

export const CheckChip = ({ children, className }: { children: ReactNode; className?: string }) => (
  <Chip tone="success" className={className}>
    <Ico name="check" size={11} stroke={2.6} />
    {children}
  </Chip>
);

/** `running` shows while the step is in progress, `label` once it is done. */
export interface ChatStep {
  app: DemoApp;
  running: string;
  label: string;
  at: number;
  done: number;
  /** Ended in a failure the agent fixes next. */
  failed?: boolean;
}

export type ChatBlock = { at: number } & (
  | { text: string }
  | { steps: ChatStep[] }
  | { node: (t: number) => ReactNode }
);

export interface ChatScript {
  prompt: string;
  /** Who answers: shown in the composer, like the app's agent picker. */
  agent: { app: DemoApp; name: string };
  /** Spoken on the phone instead of typed. */
  voice?: boolean;
  /** The line above the steps: `[at, text]`. */
  status: Array<[number, string]>;
  blocks: ChatBlock[];
  doneAt: number;
  doneLabel: string;
}

export const TYPE_AT = 250;
export const CPS = 46;
/** When your message appears in the thread. */
export const bubbleAt = (prompt: string) => typedEnd(prompt, TYPE_AT, CPS) + 380;
/** When the agent starts: a beat after your message lands, so it can be read first. Scripts time from here. */
export const sendAt = (prompt: string) => bubbleAt(prompt) + 650;
/** The still frame every film ends on before it loops. */
export const HOLD = 3200;

export function StepRow({ step, t }: { step: ChatStep; t: number }) {
  const done = t >= step.done;
  return (
    <li
      data-ci
      className={cx(
        "dm-pop dm-t flex w-full items-center gap-2.5 py-[3px] text-[13px] font-medium leading-[18px]",
        !done
          ? "text-(--d-ink)"
          : step.failed
            ? "text-(--d-danger-text)"
            : "text-(--d-success-text)",
      )}
    >
      <AppTile app={step.app} size={20} />
      <span className="min-w-0 flex-1 truncate">{done ? step.label : step.running}</span>
      {done ? (
        <Ico name={step.failed ? "x" : "check"} size={14} stroke={2.6} className="shrink-0" />
      ) : (
        <Spinner size={12} className="shrink-0 text-(--d-muted)" />
      )}
    </li>
  );
}

/**
 * True inside a region that is aria-hidden but still answers the mouse: its few controls stay
 * clickable and leave the tab order, so nothing focusable sits under aria-hidden.
 */
export const HiddenPane = createContext(false);

/** Finished steps folded into one line. Click it to open or close the list. */
function StepsStrip({ steps }: { steps: ChatStep[] }) {
  const t = useT("demos.ui");
  const [open, setOpen] = useState(false);
  const hidden = useContext(HiddenPane);
  const label = t("stepsN", { n: steps.length });
  return (
    <div data-ci className="dm-fade">
      <button
        type="button"
        tabIndex={hidden ? -1 : undefined}
        aria-expanded={open}
        onClick={(event) => {
          engage(event.currentTarget);
          setOpen(!open);
        }}
        data-steps-toggle
        className="-ms-1 flex h-[26px] items-center gap-1.5 rounded-lg px-1 text-[12.5px] font-medium text-(--d-success-text) transition-opacity hover:opacity-75"
      >
        <Ico
          name="chevron"
          size={13}
          stroke={2.4}
          className={cx("shrink-0 transition-transform duration-200", open && "rotate-90")}
        />
        <span className="flex shrink-0 -space-x-1">
          {steps.map((step) => (
            <span key={step.label} className="rounded-[6px] bg-(--d-paper) ring-2 ring-(--d-paper)">
              <AppTile app={step.app} size={20} />
            </span>
          ))}
        </span>
        <span className="shrink-0">{label}</span>
      </button>
      {open && (
        <ul className="dm-fade mt-1 flex flex-col items-start gap-0.5" aria-label={label}>
          {steps.map((step) => (
            <StepRow key={step.label} step={step} t={Infinity} />
          ))}
        </ul>
      )}
    </div>
  );
}

function StepsBlock({ steps, t, later }: { steps: ChatStep[]; t: number; later: boolean }) {
  const label = useT("demos.ui")("steps");
  const visible = steps.filter((step) => t >= step.at);
  if (later && visible.length > 1 && visible.every((step) => t >= step.done))
    return <StepsStrip steps={visible} />;
  return (
    <ul className="flex flex-col items-start gap-0.5" aria-label={label}>
      {visible.map((step) => (
        <StepRow key={step.label} step={step} t={t} />
      ))}
    </ul>
  );
}

function StreamedText({ block, t }: { block: { at: number; text: string }; t: number }) {
  const text = streamed(block.text, t, block.at, 18);
  return (
    <p data-ci className="text-[14px] leading-[21px]">
      {text}
      {text.length < block.text.length && <span className="dm-caret text-(--d-iris)" />}
    </p>
  );
}

/**
 * The thread and its composer. It types many times a second, so it is hidden from assistive tech
 * and each demo's group label describes it instead. `interactive` threads hold real controls and
 * stay exposed.
 */
export function ChatPane({
  script,
  t,
  className,
  interactive = false,
}: {
  script: ChatScript;
  t: number;
  className?: string;
  interactive?: boolean;
}) {
  const tr = useT("demos.ui");
  const { prompt, agent, voice, status, blocks } = script;
  const sent = bubbleAt(prompt);
  const start = sendAt(prompt);
  const typing = t >= TYPE_AT && t < sent;
  const draft = typing ? typed(prompt, t, TYPE_AT, CPS) : "";
  const pressed = t >= sent - 380 && t < sent + 200;
  const done = t >= script.doneAt;
  const line = status.findLast(([at]) => t >= at)?.[1] ?? tr("thinking");
  const shown = blocks.filter((block) => t >= block.at);
  return (
    <div
      className={cx("flex min-h-0 flex-col", className)}
      aria-hidden={interactive ? undefined : true}
    >
      <HiddenPane.Provider value={!interactive}>
        <ChatScroll frame={t} className="gap-3 px-3 pb-3 pt-6 @3xl:px-4">
          {t >= sent && (
            <div data-ci className="dm-rise flex flex-col items-end gap-1">
              <p className="max-w-[86%] rounded-[20px] rounded-ee-[6px] bg-(--d-ink) px-3.5 py-2 text-[14px] leading-[20px] text-(--d-on-ink)">
                {prompt}
              </p>
              {voice && (
                <span className="inline-flex items-center gap-1 pe-1 text-[11px] text-(--d-muted)">
                  <Ico name="mic" size={11} />
                  {tr("spokenOnPhone")}
                </span>
              )}
            </div>
          )}
          {t >= start + 100 && (
            <div className="dm-rise">
              <p
                data-ci
                className={cx(
                  "mb-1.5 flex items-center gap-1 text-[12px] leading-tight",
                  done ? "text-(--d-success-text)" : "text-(--d-muted)",
                )}
              >
                {done ? (
                  <>
                    <Ico name="check" size={12} stroke={2.4} />
                    {script.doneLabel}
                  </>
                ) : (
                  <span className="dm-shimmer">{line}</span>
                )}
              </p>
              <div className="flex flex-col gap-2">
                {shown.map((block, i) => {
                  if ("text" in block) return <StreamedText key={block.at} block={block} t={t} />;
                  if ("steps" in block)
                    return (
                      <StepsBlock
                        key={block.at}
                        steps={block.steps}
                        t={t}
                        later={i < shown.length - 1}
                      />
                    );
                  return (
                    <div key={block.at} data-ci className="dm-rise">
                      {block.node(t)}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </ChatScroll>
        <div className="px-3 pb-3 @3xl:px-4 @3xl:pb-4">
          <div
            className={cx(
              "dm-t flex h-11 items-center gap-2 rounded-full border bg-(--d-mist) pe-1.5 ps-4",
              typing
                ? "border-[color-mix(in_oklab,var(--d-iris)_35%,transparent)]"
                : "border-(--d-line)",
            )}
          >
            {voice && typing && <Wave className="text-(--d-iris)" />}
            <span className="min-w-0 flex-1 truncate text-[14px]">
              {draft ? (
                <>
                  {draft}
                  <span className="dm-caret text-(--d-iris)" />
                </>
              ) : (
                <span className="text-(--d-muted)">{tr(voice ? "listening" : "placeholder")}</span>
              )}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium text-(--d-muted)">
              <AppTile app={agent.app} size={18} />
              {agent.name}
            </span>
            <span
              key={pressed ? "pressed" : "idle"}
              className={cx(
                "dm-t inline-flex size-8 shrink-0 items-center justify-center rounded-full",
                draft ? "bg-(--d-ink) text-(--d-on-ink)" : "bg-(--d-line) text-(--d-muted)",
                pressed && "dm-press",
              )}
            >
              <Ico name="send" size={15} stroke={2.2} />
            </span>
          </div>
        </div>
      </HiddenPane.Provider>
    </div>
  );
}

export function Wave({ className, height = 14 }: { className?: string; height?: number }) {
  return (
    <span
      className={cx("inline-flex items-center gap-[2.5px]", className)}
      style={{ height }}
      aria-hidden
    >
      {[0, 1, 2, 3, 4].map((i) => (
        <span
          key={i}
          className="dm-wavebar block w-[2.5px] rounded-full bg-current"
          style={{ height, animationDelay: `${i * 137}ms`, animationDuration: `${800 + i * 90}ms` }}
        />
      ))}
    </span>
  );
}

/** Around a scripted tap at `at`: a hover shade, then a press, then the result. */
export function pressState(t: number, at: number): string | undefined {
  if (t >= at || t < at - 520) return undefined;
  return t >= at - 180 ? "is-down" : "is-hover";
}

/** Shows and hides by height, so whatever sits below glides instead of jumping. */
export function Collapse({
  open,
  children,
  className,
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cx(
        "dm-t grid grid-cols-[minmax(0,1fr)]",
        open ? "grid-rows-[1fr] opacity-100" : "pointer-events-none grid-rows-[0fr] opacity-0",
        className,
      )}
      aria-hidden={open ? undefined : true}
      inert={!open}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

export function DoneLine({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p
      className={cx(
        "flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-(--d-success-text)",
        className,
      )}
    >
      <Ico name="check" size={13} stroke={2.4} className="shrink-0" />
      <span className="truncate">{children}</span>
    </p>
  );
}

export interface ApprovalCopy {
  kind: string;
  title: string;
  rows: Array<[string, ReactNode]>;
  allow: string;
  done: string;
}

/** The agent asks, you press the green button at `approveAt`, and the result takes the buttons' place. */
export function ApprovalCard({
  t,
  approveAt,
  copy,
}: {
  t: number;
  approveAt: number;
  copy: ApprovalCopy;
}) {
  const tr = useT("demos.ui");
  const approved = t >= approveAt;
  return (
    <div
      className={cx(
        "dm-card-in dm-t rounded-[18px] border p-3",
        approved
          ? "border-(--d-line) bg-(--d-cloud)"
          : "border-[color-mix(in_oklab,var(--d-ink)_14%,var(--d-line))] bg-(--d-paper) shadow-[var(--d-raise)]",
      )}
    >
      <p className="text-[12.5px] leading-[17px]">
        <span className="font-semibold">{copy.kind}</span>
        <span className="text-(--d-muted)"> · {copy.title}</span>
      </p>
      <dl className="mt-2 divide-y divide-(--d-line) text-[12.5px]">
        {copy.rows.map(([key, value]) => (
          <div key={key} className="flex items-center justify-between gap-3 py-1.5">
            <dt className="shrink-0 text-(--d-muted)">{key}</dt>
            <dd className="min-w-0 truncate text-end font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="dm-stack mt-2.5 min-h-8">
        <div className={cx("grid grid-cols-[1fr_1.4fr] gap-2", approved && "is-gone")}>
          <span className="dm-btn dm-btn-2 h-8 px-3.5 text-[13px]">{tr("notNow")}</span>
          <span className={cx("dm-btn dm-btn-go h-8 px-3.5 text-[13px]", pressState(t, approveAt))}>
            {copy.allow}
          </span>
        </div>
        <div className={cx("flex h-8 items-center", !approved && "is-off")}>
          <DoneLine>{copy.done}</DoneLine>
        </div>
      </div>
    </div>
  );
}

export function ResultCard({
  icon,
  title,
  sub,
  right,
}: {
  icon: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div className="dm-card-in flex items-center gap-2.5 rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-2.5">
      {icon}
      <div className="min-w-0 flex-1 leading-tight">
        <p className="truncate text-[13px] font-semibold">{title}</p>
        {sub && <p className="truncate text-[11.5px] text-(--d-muted)">{sub}</p>}
      </div>
      {right}
    </div>
  );
}

export function AppWindow({
  app,
  title,
  sub,
  right,
  children,
  className,
  dark,
}: {
  app: DemoApp;
  title: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  dark?: boolean;
}) {
  return (
    <div
      className={cx(
        "dm-surface flex h-full min-h-0 min-w-0 flex-col",
        dark ? "dm-term" : "bg-(--d-paper)",
        className,
      )}
    >
      <div
        className={cx(
          "flex h-11 shrink-0 items-center gap-2.5 border-b px-3.5",
          dark ? "border-(--d-term-line)" : "border-(--d-line)",
        )}
      >
        <AppTile app={app} size={22} />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-[13px] font-semibold">{title}</p>
          {sub && (
            <p className={cx("truncate text-[11px]", dark ? "text-white/55" : "text-(--d-muted)")}>
              {sub}
            </p>
          )}
        </div>
        {right}
      </div>
      <div className="relative min-h-0 flex-1">{children}</div>
    </div>
  );
}

/** A card that slides up over the bottom of a surface. */
export function Sheet({ children }: { children: ReactNode }) {
  return (
    <div className="dm-sheet absolute inset-x-3 bottom-3 rounded-[14px] border border-(--d-line) bg-(--d-paper) shadow-[var(--d-raise)]">
      {children}
    </div>
  );
}

export type { IconName };
