import { HOLD } from "../scenes/types";
/* edu.study: a lecture PDF → 10 flashcards + a 5-question quiz → a wrong answer explained from slide 14 → a review before the exam. Copy: demos.edu.study. */
import { localized } from "../i18n";
import { AppTile, Ico } from "../icons";
import { ActionCard, GoButton, Seg, SourceQuote, SurfaceBar, View, YouSay } from "../edu-kit";
import { Chip, cx, sendAt } from "../kit";
import { countUp } from "../timeline";
import { eduMeta } from "./edu-meta";
import type { ScenarioScene } from "./types";

const SLIDE_NUMS = [1, 4, 8, 14, 18, 22] as const;
const WRONG = 0;
const RIGHT = 1;

export const eduStudy = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.edu.study");
  const p = eduMeta("edu.study", tr).prompt;
  const S = sendAt(p);
  const T = {
    read: S + 900, cards: S + 3600, flip: S + 5200, quiz: S + 6600, ready: S + 8000,
    pick: S + 11400, explain: S + 12600, quote: S + 14600, plan: S + 18600, add: S + 21800, mem: S + 22600, done: S + 24000,
  };
  const SLIDES = SLIDE_NUMS.map((n, i) => ({ n, t: s(`slides.${i}.title`), s: s(`slides.${i}.sub`) }));
  const OPTIONS = [0, 1, 2, 3].map((i) => s(`quiz.options.${i}`));
  const LETTERS = s("quiz.letters");
  const question = s("quiz.question");

  function Slides({ t }: { t: number }) {
    return (
      <div className="flex h-full flex-col p-4">
        <p className="mb-2.5 flex items-center gap-1.5 text-[11.5px] text-(--d-muted)">
          <Ico name="eye" size={12} />{s.rich("surface.reading", { n: countUp(t, T.read, T.cards - 300, 24, 1), total: 24, num: (c) => <span className="tabular-nums">{c}</span> })}
        </p>
        <ul className="grid min-h-0 flex-1 grid-cols-3 gap-2 @3xl:gap-3">
          {SLIDES.map((sl, i) => {
            const lit = t >= T.read + 300 + i * 380;
            const hot = sl.n === 14 && t >= T.quote;
            return (
              <li key={sl.n} className={cx("flex min-h-0 flex-col justify-between rounded-[10px] border p-2 dm-t @3xl:p-3", hot ? "dm-sel border-transparent bg-(--d-iris-soft)" : lit ? "border-(--d-line) bg-(--d-cloud)" : "border-(--d-line) bg-(--d-paper) opacity-60")}>
                <span className="text-[10px] tabular-nums text-(--d-muted)">{s("surface.slide", { n: sl.n })}</span>
                <span className="leading-tight">
                  <span className="block text-[11.5px] font-semibold @3xl:text-[13px]">{sl.t}</span>
                  <span className="hidden text-[11px] text-(--d-muted) @3xl:block">{sl.s}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  function Cards({ t }: { t: number }) {
    const back = t >= T.flip;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-4 @3xl:gap-5">
        <div className="relative h-[120px] w-full max-w-[380px] @3xl:h-[190px]">
          <div className={cx("absolute inset-0 flex flex-col items-center justify-center rounded-[18px] border border-(--d-line) bg-(--d-paper) p-4 text-center shadow-[var(--d-raise)] dm-t", back ? "opacity-0" : "opacity-100")}>
            <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-(--d-muted)">{s("cards.count")}</p>
            <p className="mt-2 text-[15px] font-semibold leading-snug @3xl:text-[19px]">{s("cards.front")}</p>
          </div>
          <div className={cx("absolute inset-0 flex flex-col items-center justify-center rounded-[18px] border border-(--d-line) bg-(--d-cloud) p-4 text-center shadow-[var(--d-raise)] dm-t", back ? "opacity-100" : "opacity-0")}>
            <p className="text-[15px] font-semibold leading-snug @3xl:text-[19px]">{s("cards.back")}</p>
            <p className="mt-1.5 text-[12px] text-(--d-muted)">{s("cards.backSub")}</p>
            <p className="mt-2.5"><Chip><Ico name="file" size={10} />{s("surface.slide", { n: 4 })}</Chip></p>
          </div>
        </div>
        <ul className="flex gap-1.5" aria-hidden>
          {Array.from({ length: 10 }, (_, i) => (
            <li key={i} className={cx("h-[22px] w-[16px] rounded-[4px] border dm-t @3xl:h-[30px] @3xl:w-[22px]", t >= T.cards + i * 140 ? "border-(--d-line) bg-(--d-cloud) opacity-100" : "translate-y-1 border-transparent opacity-0", i === 0 && "border-(--d-iris) bg-(--d-iris-soft)")} />
          ))}
        </ul>
      </div>
    );
  }

  function Quiz({ t }: { t: number }) {
    const picked = t >= T.pick;
    return (
      <div className="flex h-full flex-col gap-2.5 p-4 @3xl:gap-3 @3xl:p-5">
        <p className="flex items-center gap-2 text-[11.5px] text-(--d-muted)"><span className="tabular-nums">{s("quiz.progress")}</span><span className="ms-auto"><Chip><Ico name="file" size={10} />{s("quiz.from")}</Chip></span></p>
        <p className="text-[14px] font-semibold leading-snug @3xl:text-[16px]">{question}</p>
        <ul className="flex flex-col gap-1.5 @3xl:gap-2">
          {OPTIONS.map((o, i) => {
            const wrong = picked && i === WRONG;
            const right = t >= T.explain && i === RIGHT;
            return (
              <li key={o} className={cx("flex items-center gap-2.5 rounded-xl border px-3 py-1.5 text-[12.5px] dm-t @3xl:py-2.5 @3xl:text-[13.5px]",
                wrong ? "border-transparent bg-(--d-danger-soft) text-(--d-danger-text)" : right ? "border-transparent bg-(--d-success-soft) text-(--d-success-text)" : "border-(--d-line) bg-(--d-paper)",
                i === WRONG && t >= T.pick - 420 && t < T.pick + 100 && "edu-tap")}>
                <span className={cx("inline-flex size-5 shrink-0 items-center justify-center rounded-full border text-[10.5px] font-semibold dm-t", wrong || right ? "border-transparent" : "border-(--d-line) text-(--d-muted)")}>
                  {wrong ? <Ico name="x" size={12} stroke={2.6} /> : right ? <Ico name="check" size={12} stroke={2.6} /> : LETTERS[i]}
                </span>
                <span className="min-w-0 flex-1 truncate">{o}</span>
                {wrong && <span className="dm-fade shrink-0 text-[11px] font-medium">{s("quiz.yours")}</span>}
                {right && <span className="dm-fade shrink-0 text-[11px] font-medium">{s("quiz.correct")}</span>}
              </li>
            );
          })}
        </ul>
        <div className={cx("mt-auto hidden rounded-[14px] border border-(--d-line) bg-(--d-cloud) px-3.5 py-3 dm-t @3xl:block", t >= T.quote ? "opacity-100" : "translate-y-2 opacity-0")}>
          <p className="flex items-center gap-1.5 text-[11.5px] text-(--d-muted)"><Ico name="file" size={11} />{s("source")}</p>
          <p className="mt-1 text-[13px] leading-[19px]">{s.rich("quoteMarked", { mark: (c) => <span className="rounded bg-(--d-iris-soft) px-0.5 text-(--d-iris-text)">{c}</span> })}</p>
        </div>
      </div>
    );
  }

  function Surface({ t }: { t: number }) {
    const v = t < T.cards ? 0 : t < T.quiz + 400 ? 1 : 2;
    return (
      <div className="flex h-full flex-col">
        <SurfaceBar app="drive" title={s("surface.title")} sub={s("surface.sub")}
          right={<Seg items={[s("surface.tabs.0"), s("surface.tabs.1"), s("surface.tabs.2")]} active={v} className="hidden @xl:inline-grid" />} />
        <div className="relative min-h-0 flex-1 bg-(--d-mist)">
          <View on={v === 0}><Slides t={t} /></View>
          <View on={v === 1}><Cards t={t} /></View>
          <View on={v === 2}><Quiz t={t} /></View>
        </div>
      </div>
    );
  }

  /** Phone-only (no surface beside the chat): the quiz question with the student's answer. */
  function QuizCard({ t }: { t: number }) {
    const picked = t >= T.pick;
    return (
      <div className="rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-3">
        <p className="text-[11.5px] text-(--d-muted)">{s("quiz.phoneProgress")}</p>
        <p className="mt-1 text-[13px] font-semibold leading-snug">{question}</p>
        <ul className="mt-2 grid grid-cols-2 gap-1.5 text-[12px]">
          {OPTIONS.map((o, i) => (
            <li key={o} className={cx("truncate rounded-lg border px-2 py-1 dm-t", picked && i === WRONG ? "border-transparent bg-(--d-danger-soft) text-(--d-danger-text)" : t >= T.explain && i === RIGHT ? "border-transparent bg-(--d-success-soft) text-(--d-success-text)" : "border-(--d-line) bg-(--d-paper)")}>{LETTERS[i]}. {o}</li>
          ))}
        </ul>
      </div>
    );
  }

  return {
    app: "drive",
    appLabel: s("appLabel"),
    duration: T.done + HOLD,
    Surface,
    chat: {
      prompt: p,
      status: [[T.read, s("status.read")], [T.cards, s("status.cards")], [T.quiz, s("status.quiz")], [T.ready, s("status.ready")], [T.explain, s("status.explain")], [T.plan, s("status.plan")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: T.read, done: T.cards },
        { running: s("status.cards"), label: s("steps.1.label"), at: T.cards, done: T.quiz },
        { running: s("steps.2.running"), label: s("steps.2.label"), at: T.quiz, done: T.ready },
      ],
      blocks: [
        { at: T.ready, text: s("chat.ready"), wps: 20 },
        { at: T.ready + 1400, only: "phone", node: (t) => <QuizCard t={t} /> },
        { at: T.pick, node: () => <YouSay>{s("chat.answer")}</YouSay> },
        { at: T.explain, text: s("chat.explain"), wps: 20 },
        { at: T.quote, node: () => <SourceQuote source={s("source")}>{s("quote")}</SourceQuote> },
        { at: T.plan, text: s("chat.plan"), wps: 20 },
        {
          at: T.plan + 1600,
          node: (t) => (
            <ActionCard icon={<AppTile app="calendar" size={30} />} title={s("review.title")} sub={s("review.sub")}
              action={<GoButton t={t} at={T.add} label={s("review.add")} done={s("review.added")} />} />
          ),
        },
        { at: T.mem, node: () => <div className="flex flex-wrap gap-1.5"><Chip tone="iris" className="dm-pop"><Ico name="brain" size={10} />{s("memory")}</Chip></div> },
      ],
      doneAt: T.done,
      doneLabel: s("doneLabel"),
    },
  };
});
