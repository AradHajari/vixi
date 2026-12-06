"use client";
/**
 * Match: a quick game Vixi makes from a study set. Tap a term, then its definition. A right pair turns green and stays
 * in place; a wrong one shakes and clears. Three pairs, a move counter, then "Play again".
 * Copy: demos.eduPlay.match.
 */
import { useEffect, useState } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { Ico } from "../icons";
import { cx } from "../kit";
import { matchTiles } from "./logic";
import { PlayWindow, TryHint, usePlayIntro } from "./play-kit";

const PAIRS = 3;
const TILES = matchTiles(PAIRS);

export function MatchDemo({ className }: { className?: string }) {
  const s = useT("demos.eduPlay.match");
  const { ref } = usePlayIntro(600);
  const [sel, setSel] = useState<string | null>(null);
  const [matched, setMatched] = useState<number[]>([]);
  const [wrong, setWrong] = useState<string[]>([]);
  const [moves, setMoves] = useState(0);
  const done = matched.length === PAIRS;

  useEffect(() => {
    if (!wrong.length) return;
    const id = setTimeout(() => setWrong([]), 420);
    return () => clearTimeout(id);
  }, [wrong]);

  const tap = (id: string) => {
    const tile = TILES.find((x) => x.id === id)!;
    if (matched.includes(tile.pair) || wrong.length) return;
    if (!sel) { setSel(id); return; }
    if (sel === id) { setSel(null); return; }
    const first = TILES.find((x) => x.id === sel)!;
    setMoves((m) => m + 1);
    if (first.pair === tile.pair && first.side !== tile.side) { setMatched((m) => [...m, tile.pair]); setSel(null); }
    else { setWrong([sel, id]); setSel(null); }
  };
  const reset = () => { setSel(null); setMatched([]); setWrong([]); setMoves(0); };

  return (
    <PlayWindow id="edu.match" innerRef={ref} label={s("label")} title={s("title")} pose="celebrate" className={cx("h-[560px]", className)}>
      <div className="flex h-full flex-col px-4 pb-4 pt-4 @md:px-6">
        <div className="flex items-center justify-between gap-2">
          <p className="truncate text-[15px] font-semibold">{s("game")}</p>
          <p className="shrink-0 text-[12.5px] tabular-nums text-(--d-muted)" aria-live="polite" data-testid="match-count">{s("pairs", { n: matched.length, total: PAIRS })}</p>
        </div>
        <p className="mt-0.5 text-[12px] text-(--d-muted)">{s("from")}</p>
        <ul className="my-auto grid grid-cols-2 gap-2.5 py-4 @md:grid-cols-3" role="list">
          {TILES.map((tile) => {
            const isMatched = matched.includes(tile.pair);
            const isSel = sel === tile.id;
            const isWrong = wrong.includes(tile.id);
            return (
              <li key={tile.id} className="min-h-0">
                <button
                  type="button" onClick={() => tap(tile.id)} data-testid={`match-${tile.id}`} data-matched={isMatched}
                  aria-pressed={isSel} disabled={isMatched}
                  className={cx("relative flex h-full min-h-[76px] w-full @md:min-h-[104px] items-center justify-center rounded-[16px] border px-3 py-2 text-center leading-snug dm-t",
                    tile.side === "term" ? "text-[14.5px] font-semibold" : "text-[13px]",
                    isMatched ? "ep-pop border-[color-mix(in_oklab,var(--d-success)_55%,transparent)] bg-(--d-success-soft) text-(--d-success-text)"
                      : isWrong ? "ep-shake border-[color-mix(in_oklab,var(--d-danger)_45%,transparent)] bg-(--d-danger-soft)"
                      : isSel ? "dm-sel border-transparent bg-(--d-iris-soft) -translate-y-0.5 shadow-[var(--d-raise)]"
                      : "border-(--d-line) bg-(--d-cloud) hover:-translate-y-0.5 hover:shadow-[var(--d-raise)]")}
                >
                  {s(`${tile.side === "term" ? "terms" : "defs"}.${tile.pair}`)}
                  {isMatched && <span className="absolute end-2 top-2 inline-flex size-4 items-center justify-center rounded-full bg-(--d-success) text-white" aria-hidden><Ico name="check" size={10} stroke={2.8} /></span>}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="mt-3 flex min-h-8 items-center justify-between gap-2">
          {done ? (
            <>
              <p className="text-[13px] font-medium text-(--d-success-text)" data-testid="match-done">{s("done", { moves })}</p>
              <button type="button" onClick={reset} className="inline-flex h-8 shrink-0 items-center rounded-full bg-(--d-ink) px-3.5 text-[12.5px] font-medium text-(--d-on-ink)">{s("again")}</button>
            </>
          ) : <TryHint hidden={moves > 0 || !!sel}>{s("try")}</TryHint>}
        </div>
      </div>
    </PlayWindow>
  );
}
