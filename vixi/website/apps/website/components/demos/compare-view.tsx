"use client";
/**
 * The Compare take's surface (D2, round 3): Claude Code and Codex side by side (stacked in narrow panes). While
 * they run, each card shows a short live log; when done, the summary (files, diff, tests, time) and a green
 * "Use this fix" button. Picking one opens the PR with it; the other card steps back.
 */
import { useT } from "@vixi/ui/components/i18n/provider";
import { AppTile, Ico } from "./icons";
import { Chip, Spinner, cx, pressState } from "./kit";
import { ENGINE_NAME, type CodeEngine } from "./code-term";
import { codeCart } from "./scenarios/code-cart";

function Stat({ k, v, shown }: { k: string; v: React.ReactNode; shown: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10.5px] text-(--d-muted) @3xl:text-[11px]">{k}</dt>
      <dd className={cx("truncate text-[13px] font-semibold tabular-nums dm-t @3xl:text-[15px]", shown ? "opacity-100" : "opacity-25")}>{shown ? v : "–"}</dd>
    </div>
  );
}

function EngineCard({ t, e, pick, picked, onPick }: { t: number; e: CodeEngine; pick: CodeEngine; picked: boolean; onPick?: (e: CodeEngine) => void }) {
  const tr = useT();
  const ui = tr.sub("demos.code");
  const { COMPARE, COMPARE_END, COMPARE_LOG, RESULT } = codeCart(tr);
  const doneAt = e === "claude" ? COMPARE.claudeDone : COMPARE.codexDone;
  const done = t >= doneAt;
  const running = t >= COMPARE.runs && !done;
  const decided = picked || t >= COMPARE.pickAt;
  const chosen = decided && pick === e;
  const r = RESULT[e];
  const log = COMPARE_LOG[e].filter(([at]) => t >= at);
  const canPick = t >= COMPARE.choose;
  const merged = chosen && t >= COMPARE.merged;
  const prOpen = chosen && t >= COMPARE_END.pr;
  return (
    <div data-engine-card={e} data-chosen={chosen || undefined}
      className={cx("flex min-h-0 flex-col rounded-[16px] border bg-(--d-paper) p-3 dm-t @3xl:rounded-[18px] @3xl:p-4",
        chosen ? "border-transparent shadow-[inset_0_0_0_1.5px_var(--d-success),var(--d-raise)]" : "border-(--d-line)", decided && !chosen && "opacity-55")}>
      <div className="flex items-center gap-2">
        <AppTile app={e} size={22} />
        <p className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{ENGINE_NAME[e]}</p>
        {running && <Chip><Spinner size={10} />{ui("compare.working")}</Chip>}
        {done && !decided && <Chip tone={e === "claude" ? "iris" : "plain"} className="dm-pop">{r.note}</Chip>}
        {merged ? <Chip tone="iris" className="dm-pop"><Ico name="check" size={11} stroke={2.6} />{ui("compare.merged")}</Chip> : prOpen ? <Chip tone="success" className="dm-pop">{ui("compare.prChip")}</Chip> : null}
      </div>
      {/* the live log: only in wide panes */}
      <ul dir="ltr" className="dm-term mt-3 hidden h-[92px] flex-col justify-end overflow-hidden rounded-[10px] px-3 py-2 font-mono text-[11px] leading-[18px] @3xl:flex">
        {t < COMPARE.runs && <li className="text-white/50">{ui("compare.waiting")}</li>}
        {log.map(([at, line, tone]) => (
          <li key={at} className={cx("dm-fade truncate", tone === "ok" ? "text-[#5fe3b0]" : tone === "err" ? "text-[#ff7a7f]" : "text-white/60")}>{tone === "ok" ? "✓ " : tone === "err" ? "✗ " : "• "}{line}</li>
        ))}
      </ul>
      <dl className="mt-2.5 grid grid-cols-4 gap-2 @3xl:mt-3 @3xl:grid-cols-2 @3xl:gap-y-2.5">
        <Stat k={ui("stat.files")} v={r.files} shown={done} />
        <Stat k={ui("stat.diff")} v={<span dir="ltr"><span className="text-(--d-success-text)">+{r.add}</span> <span className="text-(--d-danger-text)">−{r.del}</span></span>} shown={done} />
        <Stat k={ui("stat.tests")} v={ui("testsPassed", { count: r.tests })} shown={done} />
        <Stat k={ui("stat.time")} v={r.time} shown={done} />
      </dl>
      <div className="mt-auto pt-2.5 @3xl:pt-4">
        <button type="button" disabled={!onPick || !canPick} onClick={onPick && canPick ? () => onPick(e) : undefined} aria-pressed={chosen}
          aria-label={ui("pick.aria", { engine: ENGINE_NAME[e] })}
          className={cx("dm-btn h-8 w-full text-[12.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--d-iris) enabled:cursor-pointer enabled:active:scale-[.97] @3xl:h-9 @3xl:text-[13px]",
            chosen ? "dm-btn-go" : canPick && !decided ? "dm-btn-go enabled:hover:bg-(--d-go-hover)" : "dm-btn-2 enabled:hover:bg-(--d-btn2-hover)",
            !picked && pick === e && pressState(t, COMPARE.pickAt), !canPick && "opacity-50")}>
          {chosen ? <><Ico name="check" size={13} stroke={2.6} />{merged ? ui("merged") : ui("compare.picked")}</> : decided ? ui("pick.useThisOne") : ui("pick.useThisFix")}
        </button>
      </div>
    </div>
  );
}

export function CompareSurface({ t, pick, picked, onPick }: { t: number; pick: CodeEngine; picked: boolean; onPick?: (e: CodeEngine) => void }) {
  const ui = useT("demos.code");
  return (
    <div className="dm-surface flex h-full flex-col bg-(--d-cloud)" data-compare>
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) bg-(--d-paper) px-3.5">
        <AppTile app="github" size={22} />
        <p className="min-w-0 flex-1 truncate text-[13px] font-semibold">{ui("compare.title")} <span className="font-normal text-(--d-muted)">· <span dir="ltr">~/dev/shop</span></span></p>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-2 gap-2 p-2 @3xl:grid-cols-2 @3xl:grid-rows-1 @3xl:gap-3 @3xl:p-4">
        <EngineCard t={t} e="claude" pick={pick} picked={picked} onPick={onPick} />
        <EngineCard t={t} e="codex" pick={pick} picked={picked} onPick={onPick} />
      </div>
    </div>
  );
}
