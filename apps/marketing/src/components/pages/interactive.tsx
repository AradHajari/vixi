import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { cx } from "../../ui/cx";
import { useT, withIslandI18n } from "../../ui/i18n/provider";
import { AppGlyph } from "../marketing/app-glyph";

type Tone = "light" | "ink";

const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  tone,
  className,
}: {
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  label: string;
  tone: Tone;
  className?: string;
}) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const index = options.findIndex((option) => option.value === value);
  const onKeyDown = (event: KeyboardEvent) => {
    const targets: Record<string, number> = {
      ArrowRight: index + 1,
      ArrowDown: index + 1,
      ArrowLeft: index - 1,
      ArrowUp: index - 1,
      Home: 0,
      End: options.length - 1,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const next = (target + options.length) % options.length;
    onChange(options[next]!.value);
    buttons.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      data-tone={tone}
      onKeyDown={onKeyDown}
      className={cx("ix-seg", className)}
      style={
        {
          "--n": options.length,
          "--i": index,
          "--x": index % 2,
          "--y": index >> 1,
        } as React.CSSProperties
      }
    >
      <span aria-hidden className="ix-seg-thumb" />
      {options.map((option, i) => (
        <button
          key={option.value}
          ref={(element) => {
            buttons.current[i] = element;
          }}
          type="button"
          role="radio"
          aria-checked={i === index}
          tabIndex={i === index ? 0 : -1}
          onClick={() => onChange(option.value)}
          className="ix-seg-opt !px-1"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Crossfades between keyed states in one grid cell while the height eases to the active one. */
function Stack<K extends string>({
  active,
  items,
  className,
  live,
}: {
  active: K;
  items: Record<K, ReactNode>;
  className?: string;
  live?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  useClientLayoutEffect(() => {
    const element = box.current?.querySelector<HTMLElement>(":scope > [data-on='true']");
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, [active]);
  return (
    <div
      ref={box}
      className={cx("ix-stack", className)}
      style={height === undefined ? undefined : { height }}
      aria-live={live ? "polite" : undefined}
    >
      {(Object.keys(items) as K[]).map((key) => (
        <div key={key} data-on={key === active} aria-hidden={key !== active} inert={key !== active}>
          {items[key]}
        </div>
      ))}
    </div>
  );
}

const MODES = ["supervised", "edits", "auto", "full"] as const;
type Mode = (typeof MODES)[number];

/** Which modes ask first, per example in `controls.modes.examples` (docs/user/permission-modes.md). */
const ASKS: ReadonlyArray<ReadonlyArray<Mode>> = [
  [],
  ["supervised"],
  ["supervised", "edits"],
  ["supervised", "edits", "auto"],
];

function Modes({ tone = "light" }: { tone?: Tone }) {
  const t = useT("controls.modes");
  const [mode, setMode] = useState<Mode>("auto");
  const ink = tone === "ink";
  return (
    <div data-tone={tone} className="ix-modes text-[14px]">
      <Segmented
        options={MODES.map((value) => ({ value, label: t(`${value}.label`) }))}
        value={mode}
        onChange={setMode}
        label={t("label")}
        tone={tone}
        className="text-[13px]"
      />
      <Stack
        live
        active={mode}
        className={cx("mt-4 text-[14.5px] leading-snug", ink ? "text-white/80" : "text-ink")}
        items={{
          supervised: <p>{t("supervised.text")}</p>,
          edits: <p>{t("edits.text")}</p>,
          auto: <p>{t("auto.text")}</p>,
          full: <p>{t("full.text")}</p>,
        }}
      />
      <ul
        className={cx("mt-3.5 divide-y", ink ? "divide-white/10" : "divide-line")}
        aria-label={t("examplesLabel")}
      >
        {t.raw<string[]>("examples").map((example, i) => {
          const asks = ASKS[i]!.includes(mode);
          return (
            <li key={example} className="flex items-center gap-3 py-2.5">
              <span className={cx("min-w-0 flex-1", ink ? "text-white" : "text-ink")}>
                {example}
              </span>
              <span className="ix-badge" data-v={asks ? "ask" : "do"}>
                <span data-on={asks} aria-hidden={!asks}>
                  {t("asks")}
                </span>
                <span data-on={!asks} aria-hidden={asks}>
                  {t("does")}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      <p className={cx("mt-2 text-[12.5px]", ink ? "text-white/55" : "text-muted")}>{t("note")}</p>
    </div>
  );
}

export const ModeSelector = withIslandI18n(Modes);

type ApprovalState = "idle" | "done" | "denied";
const RESET_MS = 3200;

/** A working approval card: a press shows its result, then the card resets. */
function Approval({ tone = "light" }: { tone?: Tone }) {
  const t = useT("landing.security.sheet");
  const [state, setState] = useState<ApprovalState>("idle");
  const actions = useRef<HTMLDivElement>(null);
  const pressed = useRef<HTMLButtonElement>(null);
  const timer = useRef(0);
  const ink = tone === "ink";

  useEffect(() => () => clearTimeout(timer.current), []);

  const press = (button: HTMLButtonElement, next: ApprovalState) => {
    // The row goes inert while the result shows, which would drop keyboard focus: hold it nearby.
    const focused = button === document.activeElement;
    if (focused) actions.current?.focus({ preventScroll: true });
    pressed.current = focused ? button : null;
    setState(next);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setState("idle");
      requestAnimationFrame(() => {
        if (document.activeElement === actions.current)
          pressed.current?.focus({ preventScroll: true });
      });
    }, RESET_MS);
  };

  const buttonClass = "ix-btn flex-1 !min-h-[38px] !text-[14px]";
  return (
    <div
      data-state={state}
      data-tone={tone}
      className={cx(
        "rounded-[20px] p-4 ring-1",
        ink ? "bg-white/[0.05] ring-white/10" : "bg-paper ring-line",
      )}
    >
      <div className="flex items-center gap-3">
        <AppGlyph app="terminal" size={32} decorative />
        <div className="min-w-0 flex-1">
          <p className={cx("truncate text-[14px] font-semibold", ink ? "text-white" : "text-ink")}>
            {t("title")}
          </p>
          <Stack
            active={state}
            className={cx("text-[12.5px]", ink ? "text-white/55" : "text-muted")}
            items={{
              idle: <p>{t("waiting")}</p>,
              done: <p>{t("sent")}</p>,
              denied: <p>{t("notSent")}</p>,
            }}
          />
        </div>
      </div>
      <p
        className={cx(
          "mt-3.5 overflow-x-auto rounded-xl px-3.5 py-2.5 font-mono text-[13px]",
          ink ? "bg-black/40 text-white/85" : "bg-mist text-ink",
        )}
      >
        pnpm db:migrate --env staging
      </p>
      <div ref={actions} tabIndex={-1} data-state={state} className="ix-actions mt-4 outline-none">
        <div className="ix-actions-row flex gap-2.5" inert={state !== "idle"}>
          <button
            type="button"
            className={cx(buttonClass, "ix-btn-deny")}
            onClick={(event) => press(event.currentTarget, "denied")}
          >
            {t("deny")}
          </button>
          <button
            type="button"
            className={cx(buttonClass, "ix-btn-approve")}
            onClick={(event) => press(event.currentTarget, "done")}
          >
            {t("approve")}
          </button>
        </div>
        <span aria-hidden className="ix-result" data-v="done">
          {t("done")}
        </span>
        <span aria-hidden className="ix-result" data-v="denied">
          {t("notSent")}
        </span>
      </div>
      <span role="status" className="sr-only">
        {state === "done" ? t("done") : state === "denied" ? t("notSent") : ""}
      </span>
    </div>
  );
}

/** The card, over the answers already given in the same chat. */
function ApprovalWithHistory({ tone = "light" }: { tone?: Tone }) {
  const t = useT("landing.security.sheet");
  const ink = tone === "ink";
  return (
    <div data-tone={tone}>
      <Approval tone={tone} />
      <ul className={cx("mt-3 divide-y px-1 text-[14px]", ink ? "divide-white/10" : "divide-line")}>
        {t.raw<Array<[string, "done" | "denied"]>>("earlier").map(([name, answer]) => (
          <li key={name} className="flex items-center gap-3 py-2.5">
            <span className={cx("min-w-0 flex-1", ink ? "text-white" : "text-ink")}>{name}</span>
            <span className="ix-badge" data-v={answer === "done" ? "do" : "no"}>
              {t(answer === "done" ? "done" : "notSent")}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export const ApprovalCard = withIslandI18n(ApprovalWithHistory);
