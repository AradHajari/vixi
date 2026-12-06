/* edu.batch: one scanned class PDF → 28 students → draft scores fill the grid → the teacher reviews a handwritten page with page-anchored deductions and approves → "Regrade with AI" on a page Vixi flagged → release to Google Classroom. Copy: demos.edu.batch. */
import { localized } from "../i18n";
import { AppTile, Ico } from "../icons";
import { ActionCard, GoButton, Seg, SurfaceBar, View } from "../edu-kit";
import { Deduction, HandPage } from "../edu-play/hand-page";
import "../edu-play/edu-play.css";
import { Chip, HUES, Person, Spinner, cx, sendAt } from "../kit";
import { countUp } from "../timeline";
import { eduMeta } from "./edu-meta";
import type { ScenarioScene } from "./types";

const N = 28;
/** Draft scores out of 5, one per student (fictional class). Index 5 and 17 are the pages Vixi flagged. */
const SCORES = [4, 5, 3, 5, 4, 4, 5, 3, 4, 5, 4, 2, 5, 4, 3, 5, 4, 4, 5, 3, 4, 5, 4, 3, 5, 4, 4, 5];
const FLAGGED = [5, 17, 23];
const HUE_LIST = [HUES.violet, HUES.sky, HUES.mint, HUES.peach, HUES.rose, HUES.sand];
/** A fictional class (names read the same in every language). Index 17 is the flagged page Vixi takes a second look at. */
const NAMES = ["Maya R.", "Leo P.", "Ana S.", "Sam K.", "Noor A.", "Eli T.", "Iris M.", "Omar B.", "Zoe L.", "Ravi D.", "Lena F.", "Kai W.", "Mia C.", "Jonas H.", "Sara V.", "Theo N.", "Ines G.", "Leo M.", "Amir Z.", "Nina O.", "Ben J.", "Yara Q.", "Tom E.", "Lucia R.", "Max U.", "Hana Y.", "Ivan X.", "Ella B."];

export const eduBatch = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.edu.batch");
  const p = eduMeta("edu.batch", tr).prompt;
  const S = sendAt(p);
  const T = {
    split: S + 900, score: S + 2600, scored: S + 7600, summary: S + 7900,
    review: S + 10600, pin1: S + 11300, pin2: S + 11900, approve: S + 14200,
    flag: S + 15600, regrade: S + 16800, regraded: S + 18400,
    ask: S + 20200, release: S + 23200, released: S + 23700, after: S + 24600, done: S + 26400,
  };
  const names = NAMES;
  const view = (t: number) => (t >= T.ask + 400 ? 2 : t >= T.review ? 1 : 0);
  const avg = (v: number) => tr.format("{v, number}", { v });

  function Grid({ t }: { t: number }) {
    const span = T.scored - T.score;
    return (
      <div className="flex h-full flex-col p-3 @3xl:p-4">
        <p className="mb-2 flex items-center justify-between text-[11.5px] text-(--d-muted)">
          <span>{t >= T.score ? s("grid.scored", { n: Math.min(N, countUp(t, T.score, T.scored, N)), total: N }) : s("grid.splitting")}</span>
          <span className="tabular-nums">{t >= T.scored ? s("grid.average", { avg: avg(3.9) }) : ""}</span>
        </p>
        <ul className="grid min-h-0 flex-1 grid-cols-4 gap-1.5 @3xl:grid-cols-7 @3xl:gap-2">
          {SCORES.map((sc, i) => {
            const seen = t >= T.split + 200 + i * 45;
            const scored = t >= T.score + (span * i) / N;
            const flagged = FLAGGED.includes(i) && t >= T.scored;
            const fixed = i === 17 && t >= T.regraded;
            return (
              <li key={i} className={cx("flex min-h-0 flex-col justify-between rounded-[9px] border p-1.5 dm-t", seen ? "opacity-100" : "opacity-0", flagged && !fixed ? "border-[color-mix(in_oklab,var(--d-warn)_55%,transparent)] bg-[color-mix(in_oklab,var(--d-warn)_8%,var(--d-paper))]" : "border-(--d-line) bg-(--d-cloud)")}>
                <span className="ep-paper block h-[38%] min-h-[14px] rounded-[3px]" aria-hidden />
                <span className="mt-1 flex items-center justify-between gap-1">
                  <span className="truncate text-[10px] text-(--d-muted)">{names[i].split(" ")[0]}</span>
                  <span className={cx("text-[10.5px] font-semibold tabular-nums", scored ? "opacity-100" : "opacity-0")} dir="ltr">{fixed ? 5 : sc}/5</span>
                </span>
              </li>
            );
          })}
        </ul>
        <div className="mt-2 hidden grid-cols-5 gap-2 @3xl:grid">
          {[96, 81, 74, 69, 88].map((v, q) => (
            <div key={q} className="text-[10.5px] text-(--d-muted)">
              <span className="flex justify-between"><span>{s("grid.q", { n: q + 1 })}</span><span className="tabular-nums">{t >= T.scored ? `${v}%` : ""}</span></span>
              <span className="mt-1 block h-1 overflow-hidden rounded-full bg-(--d-mist)"><span className="block h-full rounded-full bg-[var(--tone-grade,#c4553a)] dm-t-slow" style={{ width: t >= T.scored ? `${v}%` : "0%" }} /></span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  function Review({ t }: { t: number }) {
    const flaggedOne = t >= T.flag;
    return (
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center gap-2.5 border-b border-(--d-line) px-4 py-2">
          <Person name={flaggedOne ? names[17] : names[0]} hue={flaggedOne ? HUE_LIST[5] : HUE_LIST[0]} size={22} />
          <p className="min-w-0 flex-1 truncate text-[12.5px] font-semibold">{flaggedOne ? names[17] : names[0]} <span className="font-normal text-(--d-muted)">· {flaggedOne ? s("review.whereFlag") : s("review.where")}</span></p>
          {flaggedOne && !(t >= T.regraded) && <Chip tone="warn">{s("review.flag")}</Chip>}
          <span className="text-[12.5px] font-semibold tabular-nums" dir="ltr">{flaggedOne ? (t >= T.regraded ? "5/5" : "4/5") : "3/5"}</span>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3 overflow-hidden p-3 @3xl:p-4">
          {flaggedOne ? (
            <div className="ep-paper relative flex flex-col overflow-hidden rounded-[10px] p-4" dir="ltr">
              <p className="text-[10px] font-medium uppercase tracking-[0.08em] text-[#23314f]/50">{s("review.page2")}</p>
              <p className="mt-1 text-[12px] font-semibold text-[#23314f]" dir="auto">{s("review.q2")}</p>
              <p className="ep-hand mt-3 -rotate-1 text-[17px] blur-[0.6px]">3x − 4 = 17</p>
              <p className="ep-hand mt-1 -rotate-1 text-[17px] blur-[0.9px]">3x = 21</p>
              <p className={cx("ep-hand mt-1 -rotate-2 text-[18px] dm-t", t >= T.regrade ? "rounded bg-[color-mix(in_oklab,var(--d-iris)_14%,transparent)] blur-0" : "blur-[1.4px]")}>x = 7</p>
            </div>
          ) : (
            <HandPage question={s("review.q4")} page={s("review.page")}
              pins={[{ n: 1, line: 2, on: t >= T.pin1 }, { n: 2, line: 3, on: t >= T.pin2 }]} />
          )}
          <div className="flex min-h-0 flex-col gap-2">
            {flaggedOne ? (
              <>
                <Deduction n={1} marks={s("review.minus", { n: 1 })} page={s("review.pageShort1")} item={s("review.items.2")} struck={t >= T.regraded}
                  note={t >= T.regraded ? s("review.regradeNote") : undefined}>{s("review.d3")}</Deduction>
                <span className={cx("inline-flex h-8 w-fit items-center gap-1.5 rounded-full px-3 text-[12px] font-medium dm-t", t >= T.regrade && t < T.regraded ? "bg-(--d-iris-soft) text-(--d-iris-text)" : "bg-(--d-mist)", t >= T.regrade - 380 && t < T.regrade + 60 && "edu-tap")}>
                  {t >= T.regrade && t < T.regraded ? <><Spinner size={11} />{s("review.regrading")}</> : <><Ico name="sparkle" size={12} />{s("review.regrade")}</>}
                </span>
              </>
            ) : (
              <>
                {t >= T.pin1 && <div className="dm-rise"><Deduction n={1} marks={s("review.minus", { n: 1 })} page={s("review.pageShort")} item={s("review.items.0")}>{s("review.d1")}</Deduction></div>}
                {t >= T.pin2 && <div className="dm-rise"><Deduction n={2} marks={s("review.minus", { n: 1 })} page={s("review.pageShort")} item={s("review.items.1")}>{s("review.d2")}</Deduction></div>}
                {t >= T.pin2 + 600 && <div className="dm-fade mt-auto flex justify-end"><GoButton t={t} at={T.approve} label={s("review.approve")} done={s("review.approved")} /></div>}
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  function Release({ t }: { t: number }) {
    return (
      <div className="flex h-full flex-col">
        <ul className="min-h-0 flex-1 overflow-hidden">
          {names.slice(0, 7).map((n, i) => {
            const back = t >= T.released + i * 260;
            return (
              <li key={i} className="flex items-center gap-2.5 border-b border-(--d-line) px-4 py-2 text-[12.5px]">
                <Person name={n} hue={HUE_LIST[i % 6]} size={22} />
                <span className="min-w-0 flex-1 truncate">{n}</span>
                <span className="w-10 text-end font-semibold tabular-nums" dir="ltr">{SCORES[i]}/5</span>
                <span className="flex w-[100px] justify-end">{back ? <Chip tone="success" className="dm-pop">{s("release.returned")}</Chip> : <Chip>{s("release.approved")}</Chip>}</span>
              </li>
            );
          })}
        </ul>
        <p className="flex shrink-0 items-center justify-between border-t border-(--d-line) px-4 py-2 text-[11.5px] text-(--d-muted)">
          <span>{s("release.more", { n: N - 7 })}</span><span>{t >= T.released ? s("release.where") : ""}</span>
        </p>
      </div>
    );
  }

  function Surface({ t }: { t: number }) {
    const v = view(t);
    return (
      <div className="flex h-full flex-col">
        <SurfaceBar app="files" title={s("surface.title")} sub={s("surface.sub")}
          right={<Seg items={[s("surface.grid"), s("surface.review"), s("surface.release")]} active={v} />} />
        <div className="relative min-h-0 flex-1">
          <View on={v === 0}><Grid t={t} /></View>
          <View on={v === 1}><Review t={t} /></View>
          <View on={v === 2}><Release t={t} /></View>
        </div>
      </div>
    );
  }

  return {
    app: "files",
    appLabel: s("appLabel"),
    duration: T.done + 5200,
    Surface,
    chat: {
      prompt: p,
      status: [[T.split, s("status.split")], [T.score, s("status.score")], [T.summary, s("status.summary")], [T.review, s("status.review")], [T.ask, s("status.ask")], [T.release, s("status.release")]],
      steps: [
        { running: s("status.split"), label: s("steps.0"), at: T.split, done: T.score },
        { running: s("status.score"), label: s("steps.1"), at: T.score, done: T.scored },
      ],
      blocks: [
        { at: T.summary, text: s("chat.summary", { avg: avg(3.9) }), wps: 20 },
        { at: T.regraded + 200, text: s("chat.regraded"), wps: 20 },
        {
          at: T.ask,
          node: (t) => (
            <ActionCard icon={<AppTile app="files" size={30} />} title={s("approve.title")} sub={s("approve.sub")}
              rows={[[s("approve.grades"), s("approve.gradesValue")], [s("approve.feedback"), s("approve.feedbackValue")], [s("approve.students"), s("approve.studentsValue")]]}
              action={<GoButton t={t} at={T.release} label={s("approve.action")} done={s("approve.done")} />} />
          ),
        },
        { at: T.after, text: s("chat.after"), wps: 20 },
      ],
      doneAt: T.done,
      doneLabel: s("doneLabel"),
    },
  };
});
