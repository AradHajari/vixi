/**
 * The coding agent's terminal for the code films (D2, round 3), with two skins that read like the real tools:
 * Claude Code (✻ welcome box, "> " prompt, ⏺ tool calls with ⎿ results) and Codex (>_ header, "› " prompt,
 * • actions with └ results). Vixi's prompts are marked "From Vixi". Sheets (the diff Vixi reviews, the PR) slide
 * up over the bottom. Pure function of `t`.
 */
"use client";
import type { ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { AppTile, Ico } from "./icons";
import { Chip, Spinner, cx } from "./kit";

export type CodeEngine = "claude" | "codex";
export const ENGINE_NAME: Record<CodeEngine, string> = { claude: "Claude Code", codex: "Codex" };

type Base = { at: number; until?: number };
export type CodeLine =
  /** A prompt Vixi wrote for the agent. */
  | (Base & { kind: "prompt"; text: string; from?: string })
  /** The agent narrating what it will do. */
  | (Base & { kind: "say"; text: ReactNode })
  /** A tool call or action, with result lines under it. `tone` colours the marker. */
  | (Base & { kind: "tool"; head: ReactNode; out?: Array<{ at?: number; text: ReactNode; tone?: Tone }>; tone?: Tone })
  /** The agent's working indicator (shows only between `at` and `until`). */
  | (Base & { kind: "work"; text: string });
type Tone = "ok" | "err" | "edit" | "dim" | "link" | "plain";

const TONE: Record<Tone, string> = { ok: "text-[#5fe3b0]", err: "text-[#ff7a7f]", edit: "text-[#ffb38a]", dim: "text-white/50", link: "text-[#5ec8ff]", plain: "text-white/85" };
const on = (t: number, at?: number, until?: number) => (at === undefined || t >= at) && (until === undefined || t < until);

export type CodeSheet = { key: string; from: number; to?: number; node: (t: number) => ReactNode };

function Welcome({ engine, cwd }: { engine: CodeEngine; cwd: string }) {
  if (engine === "claude") {
    return (
      <div className="mb-3 rounded-[8px] border border-[#d97757]/45 px-3 py-2">
        <p className="font-sans text-[12.5px] font-semibold text-white/90"><span className="text-[#d97757]">✻</span> Welcome to Claude Code</p>
        <p className="mt-0.5 text-white/50">cwd: {cwd}</p>
      </div>
    );
  }
  return (
    <div className="mb-3 rounded-[8px] border border-white/15 px-3 py-2">
      <p className="text-[12.5px] font-semibold text-white/90"><span className="text-white/55">&gt;_</span> OpenAI Codex</p>
      <p className="mt-0.5 text-white/50">model: gpt-5-codex · directory: {cwd}</p>
    </div>
  );
}

function Line({ engine, l, t }: { engine: CodeEngine; l: CodeLine; t: number }) {
  const ui = useT("demos.code.term");
  const claude = engine === "claude";
  if (l.kind === "prompt") {
    return claude ? (
      <div className="dm-fade my-2 rounded-[8px] border border-white/15 px-3 py-1.5">
        <p dir="auto" className="mb-0.5 font-sans text-[10.5px] font-medium text-white/50">{l.from ?? ui("fromTuti")}</p>
        <p dir="auto" className="whitespace-pre-line font-sans text-[12px] leading-[17px] text-white/88"><span className="font-mono text-white/50">&gt; </span>{l.text}</p>
      </div>
    ) : (
      <div className="dm-fade my-2 rounded-[6px] bg-white/[.06] px-3 py-1.5">
        <p dir="auto" className="mb-0.5 font-sans text-[10.5px] font-medium text-white/50">{l.from ?? ui("fromTuti")}</p>
        <p dir="auto" className="whitespace-pre-line font-sans text-[12px] leading-[17px] text-white/88"><span className="font-mono text-[#5ec8ff]">› </span>{l.text}</p>
      </div>
    );
  }
  if (l.kind === "say") {
    return <div className="dm-fade mt-1 flex gap-2 text-white/80"><span className={claude ? "text-white/90" : "text-white/55"}>{claude ? "⏺" : "•"}</span><span dir="auto" className="min-w-0 font-sans text-[12px]">{l.text}</span></div>;
  }
  if (l.kind === "work") {
    return claude ? (
      <div className="mt-1 flex items-center gap-2 text-[#d97757]"><span className="dm-spin inline-block">✻</span><span className="dm-shimmer">{l.text}</span><span className="text-white/50">(esc to interrupt)</span></div>
    ) : (
      <div className="mt-1 flex items-center gap-2 text-white/60"><Spinner size={10} /><span className="dm-shimmer">{l.text}</span><span className="text-white/50">· esc to interrupt</span></div>
    );
  }
  const mark = claude ? "⏺" : "•";
  return (
    <div className="dm-fade mt-1">
      <div className="flex gap-2"><span className={TONE[l.tone ?? (claude ? "ok" : "dim")]}>{mark}</span><span className="min-w-0 truncate text-white/90">{l.head}</span></div>
      {l.out?.filter((o) => on(t, o.at)).map((o, i) => (
        <div key={i} className={cx("dm-fade flex gap-2 pl-[2px]", TONE[o.tone ?? "dim"])}><span className="shrink-0 text-white/50">{claude ? (i === 0 ? "  ⎿" : "   ") : (i === 0 ? "  └" : "   ")}</span><span className="min-w-0 truncate">{o.text}</span></div>
      ))}
    </div>
  );
}

/** The terminal window. `right` goes in the title bar (e.g. a model label). */
export function CodeTerm({ t, engine, cwd, lines, sheets = [], where }: {
  t: number; engine: CodeEngine; cwd: string; lines: CodeLine[]; sheets?: CodeSheet[]; where?: string;
}) {
  const ui = useT("demos.code.term");
  const active = sheets.filter((s) => on(t, s.from, s.to));
  const name = ENGINE_NAME[engine];
  return (
    <div className="relative h-full" data-engine={engine}>
      <div className="dm-surface dm-term flex h-full flex-col">
        <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-term-line) px-3.5">
          <AppTile app={engine} size={22} />
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-[13px] font-semibold">{ui("your", { name })}</p>
            <p className="truncate text-[11px] text-white/50"><span dir="ltr">{cwd}</span> · {where ?? ui("onMac")}</p>
          </div>
          <span className="shrink-0 rounded-full bg-white/8 px-2.5 py-0.5 text-[11px] font-medium text-white/60">{ui("driven")}</span>
        </div>
        <div dir="ltr" className={cx("flex min-h-0 flex-1 flex-col justify-end overflow-hidden px-4 pt-3 text-start font-mono text-[11.5px] leading-[19px] dm-t @3xl:text-[12.5px] @3xl:leading-[21px]", active.length ? "pb-[156px] @3xl:pb-[184px]" : "pb-3")}>
          <div className="flex shrink-0 grow flex-col">
            <Welcome engine={engine} cwd={cwd} />
            {lines.map((l, i) => (on(t, l.at, l.until) ? <Line key={i} engine={engine} l={l} t={t} /> : null))}
          </div>
        </div>
        <div className="shrink-0 px-3 pb-3">
          <div className={cx("flex h-8 items-center gap-2 px-3 text-[11.5px] text-white/50", engine === "claude" ? "rounded-[8px] border border-white/12" : "rounded-[6px] bg-white/[.05]")}>
            <span className={engine === "claude" ? "font-mono text-white/50" : "font-mono text-[#5ec8ff]"}>{engine === "claude" ? ">" : "›"}</span>
            <span className="truncate">{ui("driving")}</span>
            <span dir="ltr" className="ms-auto hidden shrink-0 text-[10.5px] text-white/50 @3xl:inline">{engine === "claude" ? "⏵⏵ accept edits on" : "92% context left"}</span>
          </div>
        </div>
      </div>
      {active.map((s) => <div key={s.key} className="dm-sheet absolute inset-x-3 bottom-3 rounded-[14px] border border-(--d-line) bg-(--d-paper) shadow-[var(--d-raise)]">{s.node(t)}</div>)}
    </div>
  );
}

/**
 * The pull request, with its merge state: checks run, then pass; after `mergedAt` it shows Merged (the PR icon
 * turns iris, like GitHub's merged purple).
 */
export function PrMergeSheet({ t, title, num, branch, meta, checksAt, mergedAt, by }: {
  t: number; title: string; num: number; branch: string; meta: string; checksAt: number; mergedAt?: number; by: CodeEngine;
}) {
  const ui = useT("demos.code.term");
  const merged = mergedAt !== undefined && t >= mergedAt;
  return (
    <div className="p-3.5" data-pr={merged ? "merged" : "open"}>
      <div className="flex items-start gap-2.5">
        <span className={cx("mt-0.5 inline-flex size-7 items-center justify-center rounded-full dm-t", merged ? "bg-(--d-iris-soft) text-(--d-iris-text)" : "bg-(--d-success-soft) text-(--d-success-text)")}><Ico name="pr" size={15} /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-semibold">{title} <span className="font-normal text-(--d-muted)">#{num}</span></p>
          <p className="truncate text-[11.5px] text-(--d-muted)"><span dir="ltr">{branch} → main</span> · {meta}</p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {t >= checksAt ? <Chip tone="success"><Ico name="check" size={11} stroke={2.6} />{ui("checksPassing")}</Chip> : <Chip><Spinner size={10} />{ui("checksRunning")}</Chip>}
        {merged ? <Chip tone="iris" className="dm-pop"><Ico name="check" size={11} stroke={2.6} />{ui("merged")}</Chip> : <Chip><AppTile app={by} size={13} />{ENGINE_NAME[by]}</Chip>}
      </div>
    </div>
  );
}
