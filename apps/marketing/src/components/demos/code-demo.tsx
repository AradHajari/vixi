import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { cx } from "../../ui/cx";
import { useT, withIslandI18n } from "../../ui/i18n/provider";
import {
  codeTakes,
  type Comparison,
  DIFFS,
  type Engine,
  ENGINE_NAME,
  ENGINES,
  type LogLine,
  PULL_REQUEST,
  RESULTS,
  type Take,
} from "./code-takes";
import { CHAT_PANE, PANES, PlayButton, WindowDots } from "./demo";
import { useFilm } from "./hooks";
import { AppTile, Ico } from "./icons";
import { AppWindow, ChatPane, CheckChip, Chip, pressState, Sheet, Spinner } from "./kit";
import { DiffCount, DiffLines, DiffSheet, PullRequestSheet } from "./surfaces";

const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

type Mode = Engine | "compare";
const MODES = ["claude", "codex", "compare"] as const;

function Modes({ mode, onPick }: { mode: Mode; onPick: (mode: Mode) => void }) {
  const t = useT("demos.code.modes");
  const row = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; width: number }>();
  const index = MODES.indexOf(mode);
  useClientLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    const place = () => {
      const button = element.querySelectorAll<HTMLElement>("[role=radio]")[index];
      if (button) setThumb({ x: button.offsetLeft, width: button.offsetWidth });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    return () => observer.disconnect();
  }, [index]);
  const onKeyDown = (event: KeyboardEvent) => {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + MODES.length) % MODES.length;
    onPick(MODES[next]!);
    row.current?.querySelectorAll<HTMLElement>("[role=radio]")[next]?.focus();
  };
  return (
    <div
      ref={row}
      role="radiogroup"
      aria-label={t("label")}
      onKeyDown={onKeyDown}
      className="relative inline-flex rounded-full bg-(--d-mist) p-[3px] ring-1 ring-inset ring-(--d-line)"
    >
      <span
        aria-hidden
        className="cd-thumb absolute inset-y-[3px] left-0 rounded-full bg-(--d-paper) shadow-[0_1px_2px_rgba(15,15,30,.12),0_2px_8px_-2px_rgba(15,15,30,.12)]"
        style={
          thumb ? { width: thumb.width, transform: `translateX(${thumb.x}px)` } : { opacity: 0 }
        }
      />
      {MODES.map((value) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={value === mode}
          tabIndex={value === mode ? 0 : -1}
          onClick={() => onPick(value)}
          className={cx(
            "relative z-10 inline-flex h-7 items-center whitespace-nowrap rounded-full px-3 text-[12.5px] font-medium transition-colors @md:px-3.5",
            value === mode ? "text-(--d-ink)" : "text-(--d-muted) hover:text-(--d-ink)",
          )}
        >
          {value === "compare" ? t("compare") : ENGINE_NAME[value]}
        </button>
      ))}
    </div>
  );
}

const LOG_TONE = {
  say: "text-white/80",
  run: "text-white/90",
  file: "text-white/90",
  ok: "text-[#5fe3b0]",
  error: "text-[#ff7a7f]",
} as const;
const LOG_MARK = {
  say: "text-white/50",
  run: "text-[#8b7cff]",
  file: "text-[#ffb38a]",
  ok: "text-[#5fe3b0]",
  error: "text-[#ff7a7f]",
} as const;

function Log({ line }: { line: LogLine }) {
  return (
    <div className="dm-fade mt-1">
      <p className="flex gap-2.5">
        <span className={cx("shrink-0", LOG_MARK[line.kind])}>
          {line.kind === "ok" ? "✓" : line.kind === "error" ? "✗" : line.kind === "run" ? "$" : "•"}
        </span>
        <span
          className={cx(
            "min-w-0 truncate",
            LOG_TONE[line.kind],
            line.kind === "say" && "font-sans",
          )}
        >
          {line.text}
        </span>
      </p>
      {line.out && <p className="truncate ps-[19px] text-white/50">{line.out}</p>}
    </div>
  );
}

/** What one agent does in its own copy of the project. */
function WorkLog({ engine, take, t: now }: { engine: Engine; take: Take; t: number }) {
  const t = useT("demos.code");
  const result = RESULTS[engine];
  const showDiff = now >= take.diff.from && now < take.diff.to;
  const showPullRequest = now >= take.pullRequestAt;
  return (
    <div className="relative h-full">
      <AppWindow
        dark
        app={engine}
        title={ENGINE_NAME[engine]}
        sub={`~/shop · ${PULL_REQUEST.branch}`}
        right={
          <span className="shrink-0 rounded-full bg-white/8 px-2.5 py-0.5 text-[11px] font-medium text-white/60">
            {t("worktree")}
          </span>
        }
      >
        <div
          className={cx(
            "dm-t flex h-full flex-col justify-end overflow-hidden px-4 pt-3 font-mono text-[11.5px] leading-[19px] @3xl:text-[12.5px] @3xl:leading-[21px]",
            showDiff ? "pb-[146px] @3xl:pb-[156px]" : showPullRequest ? "pb-[118px]" : "pb-4",
          )}
        >
          <div className="flex shrink-0 grow flex-col">
            {take.log.map((line) => now >= line.at && <Log key={line.at} line={line} />)}
          </div>
        </div>
      </AppWindow>
      {showDiff && (
        <Sheet key="diff">
          <DiffSheet {...take.diff} />
        </Sheet>
      )}
      {showPullRequest && (
        <Sheet key="pr">
          <PullRequestSheet
            t={now}
            title={t("title")}
            number={PULL_REQUEST.number}
            branch={PULL_REQUEST.branch}
            meta={<DiffCount add={result.add} del={result.del} />}
            checksAt={take.checksAt}
            mergedAt={take.mergedAt}
            chip={
              <Chip>
                <AppTile app={engine} size={13} />
                {ENGINE_NAME[engine]}
              </Chip>
            }
          />
        </Sheet>
      )}
    </div>
  );
}

function EngineCard({
  engine,
  script,
  t: now,
  picked,
  onPick,
}: {
  engine: Engine;
  script: Comparison;
  t: number;
  /** The visitor's choice, or undefined while the script decides. */
  picked: Engine | undefined;
  onPick: (engine: Engine) => void;
}) {
  const t = useT("demos.code");
  const result = RESULTS[engine];
  const done = now >= script.at[engine];
  const decided = picked !== undefined || now >= script.at.pick;
  const chosen = decided && (picked ?? "claude") === engine;
  const canPick = now >= script.at.choose;
  const stats = [
    [t("stats.change"), <DiffCount key="diff" add={result.add} del={result.del} />],
    [t("stats.tests"), t("passed", { count: result.tests })],
    [t("stats.files"), result.files],
    [t("stats.time"), result.time],
  ] as const;
  return (
    <div
      className={cx(
        "dm-t flex min-h-0 flex-col rounded-[16px] border bg-(--d-paper) p-3 @3xl:rounded-[18px] @3xl:p-4",
        chosen
          ? "border-transparent shadow-[inset_0_0_0_1.5px_var(--d-success),var(--d-raise)]"
          : "border-(--d-line)",
      )}
    >
      <div className="flex items-center gap-2">
        <AppTile app={engine} size={22} />
        <p className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{ENGINE_NAME[engine]}</p>
        {!done && now >= script.at.run && (
          <Chip>
            <Spinner size={10} />
            {t("compare.working")}
          </Chip>
        )}
        {done && !decided && <Chip className="dm-pop">{t(`${engine}.note`)}</Chip>}
        {chosen && now >= script.opened && (
          <CheckChip className="dm-pop">
            {t(now >= script.merged ? "compare.merged" : "compare.opened")}
          </CheckChip>
        )}
      </div>
      <ul className="dm-term mt-3 hidden h-[92px] flex-col justify-end overflow-hidden rounded-[10px] px-3 py-2 text-[11.5px] leading-[18px] @3xl:flex">
        {script.log[engine].map(
          ([at, text, tone]) =>
            now >= at && (
              <li
                key={at}
                className={cx(
                  "dm-fade truncate",
                  tone === "ok" ? LOG_TONE.ok : tone === "error" ? LOG_TONE.error : "text-white/60",
                )}
              >
                {tone === "ok" ? "✓ " : tone === "error" ? "✗ " : "• "}
                {text}
              </li>
            ),
        )}
      </ul>
      <dl className="mt-2.5 grid grid-cols-4 gap-2 @3xl:mt-3 @3xl:grid-cols-2 @3xl:gap-y-2.5">
        {stats.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="truncate text-[10.5px] text-(--d-muted) @3xl:text-[11px]">{label}</dt>
            <dd className="h-5 truncate text-[12px] font-semibold tabular-nums @3xl:h-6 @3xl:text-[14.5px]">
              {done ? (
                <span className="dm-fade">{value}</span>
              ) : (
                <span className="text-(--d-muted)">–</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {done && (
        <div className="dm-land mt-2 hidden overflow-hidden rounded-[10px] border border-(--d-line) @3xl:block">
          <p className="truncate border-b border-(--d-line) px-3 py-1.5 font-mono text-[11px] font-medium">
            {DIFFS[engine].file}
          </p>
          <DiffLines lines={DIFFS[engine].lines} />
        </div>
      )}
      <div className="mt-auto pt-2.5 @3xl:pt-4">
        <button
          type="button"
          disabled={!canPick}
          onClick={() => onPick(engine)}
          aria-pressed={chosen}
          aria-label={t("compare.pickLabel", { engine: ENGINE_NAME[engine] })}
          className={cx(
            "dm-btn h-8 w-full text-[12.5px] enabled:cursor-pointer enabled:active:scale-[.97] disabled:opacity-50 @3xl:h-9 @3xl:text-[13px]",
            decided && !chosen ? "dm-btn-2" : "dm-btn-go",
            engine === "claude" && picked === undefined && pressState(now, script.at.pick),
          )}
        >
          {chosen ? (
            <>
              <Ico name="check" size={13} stroke={2.6} />
              {t("compare.picked")}
            </>
          ) : (
            t("compare.pick")
          )}
        </button>
      </div>
    </div>
  );
}

/** Two agents on one bug. Untouched it plays all three views in turn; a chosen one loops. */
function CodeDemo() {
  const t = useT("demos.code");
  const label = useT("demos.ui");
  const { prompt, start, takes, comparison } = useMemo(() => codeTakes(t), [t]);
  const ref = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<Mode>("claude");
  const [chosen, setChosen] = useState(false);
  const [picked, setPicked] = useState<Engine>();
  /** Bumps on every start, so the view crossfades even into itself. */
  const [run, setRun] = useState(0);
  const afterSend = start - 420;
  const take = mode === "compare" ? undefined : takes[mode];

  const show = (next: Mode, from: number) => {
    setMode(next);
    setPicked(undefined);
    setRun(run + 1);
    film.seek(from);
  };
  const film = useFilm(ref, {
    duration: take?.duration ?? comparison.duration,
    onEnd: () => {
      if (chosen) return show(mode, afterSend);
      const next = MODES[(MODES.indexOf(mode) + 1) % MODES.length]!;
      show(next, next === "claude" ? 0 : afterSend);
    },
  });
  const choose = (next: Mode) => {
    setChosen(true);
    show(next, afterSend);
    film.setPaused(false);
  };
  const pick = (engine: Engine) => {
    setChosen(true);
    setPicked(engine);
    if (film.now() < comparison.at.pick || engine !== (picked ?? "claude"))
      film.seek(comparison.at.pick);
    film.setPaused(false);
  };

  return (
    <div ref={ref} className="dm @container w-full" data-demo="code" data-mode={mode}>
      <div
        className="dm-card flex h-[680px] flex-col @3xl:h-[600px]"
        role="group"
        aria-label={label("label", { title: t("title"), prompt })}
      >
        <div className="relative flex h-12 shrink-0 items-center gap-2 border-b border-(--d-line) bg-(--d-cloud) px-3 @md:px-4">
          <WindowDots className="hidden @md:flex" />
          <div className="no-scrollbar flex min-w-0 flex-1 overflow-x-auto @md:absolute @md:inset-x-28 @md:justify-center">
            <Modes mode={mode} onPick={choose} />
          </div>
          <span className="ms-auto shrink-0">
            <PlayButton film={film} />
          </span>
        </div>
        <div key={`${mode}-${run}`} className={cx(PANES, run > 0 && "cd-in")}>
          <ChatPane
            script={take ? take.chat : comparison.chat(picked ?? "claude")}
            t={film.t}
            className={CHAT_PANE}
          />
          <div
            className="dm-pane relative min-h-0 overflow-hidden bg-(--d-mist)"
            aria-hidden={mode !== "compare" || undefined}
            inert={mode !== "compare"}
          >
            {take && mode !== "compare" ? (
              <WorkLog engine={mode} take={take} t={film.t} />
            ) : (
              <AppWindow
                app="github"
                title={
                  <>
                    {t("title")}{" "}
                    <span className="font-normal text-(--d-muted)">· {t("compare.title")}</span>
                  </>
                }
                className="!bg-(--d-cloud)"
              >
                <div className="grid h-full grid-cols-1 grid-rows-2 gap-2 p-2 @3xl:grid-cols-2 @3xl:grid-rows-1 @3xl:gap-3 @3xl:p-4">
                  {ENGINES.map((engine) => (
                    <EngineCard
                      key={engine}
                      engine={engine}
                      script={comparison}
                      t={film.t}
                      picked={picked}
                      onPick={pick}
                    />
                  ))}
                </div>
              </AppWindow>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export const CodeDemoIsland = withIslandI18n(CodeDemo);
