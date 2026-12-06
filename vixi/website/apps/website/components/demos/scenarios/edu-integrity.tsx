import { HOLD } from "../scenes/types";
/* edu.integrity: "write my essay" → study mode offers to outline, explain and give feedback → the student writes a thesis → feedback. Copy: demos.edu.integrity. */
import { localized } from "../i18n";
import { Ico } from "../icons";
import { SourceQuote, SurfaceBar, YouSay } from "../edu-kit";
import { Chip, cx, sendAt } from "../kit";
import { typed } from "../timeline";
import { eduMeta } from "./edu-meta";
import type { ScenarioScene } from "./types";

const PICK = 2;

export const eduIntegrity = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.edu.integrity");
  const p = eduMeta("edu.integrity", tr).prompt;
  const S = sendAt(p);
  const T = {
    mode: S + 900, brief: S + 2000, reply: S + 3700, offer: S + 7600, pick: S + 10400, you1: S + 11000,
    coach: S + 12400, quote: S + 15600, frame: S + 19000, you2: S + 22200, typeEnd: S + 25800, feedback: S + 27200, done: S + 29400,
  };
  const OFFERS = [s("offers.0"), s("offers.1"), s("offers.2")];
  const THESIS = s("thesis");
  const BRIEF = [s("brief.0"), s("brief.1"), s("brief.2")];

  function Surface({ t }: { t: number }) {
    const thesis = typed(THESIS, t, T.you2, 46);
    const fb = t >= T.feedback;
    return (
      <div className="flex h-full flex-col">
        <SurfaceBar app="drive" title={s("surface.title")} sub={s("surface.sub")}
          right={<Chip tone="iris"><Ico name="shield" size={10} />{s("surface.mode")}</Chip>} />
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] bg-(--d-mist) @3xl:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
          <div className="hidden min-h-0 flex-col gap-2 border-e border-(--d-line) bg-(--d-cloud) p-4 @3xl:flex">
            <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-(--d-muted)">{s("surface.brief")}</p>
            {BRIEF.map((l, i) => (
              <p key={l} className={cx("rounded-lg px-1.5 py-1 text-[12.5px] leading-[18px] dm-t", t >= T.brief + 300 + i * 450 && t < T.reply + 2400 ? "bg-(--d-iris-soft)" : "")}>{l}</p>
            ))}
            <p className="mt-3 text-[11px] font-medium uppercase tracking-[0.06em] text-(--d-muted)">{s("surface.notes")}</p>
            <p className={cx("rounded-lg px-1.5 py-1 text-[12.5px] leading-[18px] dm-t", t >= T.quote && t < T.frame + 1500 ? "bg-(--d-iris-soft)" : "")}>{s("surface.note1")}</p>
            <p className="px-1.5 text-[12.5px] leading-[18px] text-(--d-muted)">{s("surface.note2")}</p>
          </div>
          <div className="flex min-h-0 flex-col overflow-hidden bg-(--d-paper) px-5 py-4 @3xl:px-7 @3xl:py-6">
            <p className="text-[17px] font-semibold tracking-[-0.01em] @3xl:text-[20px]">{s("surface.docTitle")}</p>
            <p className="mt-0.5 text-[11.5px] text-(--d-muted)">{s("surface.draft")}</p>
            <p className="mt-4 text-[11px] font-medium uppercase tracking-[0.06em] text-(--d-muted)">{s("surface.thesis")}</p>
            <p className={cx("mt-1 min-h-[60px] rounded-lg px-1.5 py-1 text-[13px] leading-[20px] dm-t @3xl:text-[14px] @3xl:leading-[22px]", fb && "bg-(--d-success-soft)")}>
              {thesis ? <>{thesis}{thesis.length < THESIS.length && <span className="dm-caret text-(--d-iris)" />}</> : <span className="text-(--d-muted)">{s("surface.placeholder")}</span>}
            </p>
            <div className={cx("mt-3 rounded-[14px] border border-(--d-line) bg-(--d-cloud) p-3 dm-t", fb ? "opacity-100" : "translate-y-2 opacity-0")}>
              <p className="flex items-center gap-1.5 text-[11.5px] font-semibold"><Ico name="bubble" size={12} className="text-(--d-iris)" />{s("surface.commentTitle")}</p>
              <p className="mt-1 text-[12.5px] leading-[18px] text-(--d-muted)">{s("surface.comment")}</p>
            </div>
            <p className="mt-auto hidden items-start gap-1.5 pt-3 text-[11.5px] leading-snug text-(--d-muted) @3xl:flex">
              <Ico name="shield" size={12} className="mt-px shrink-0" />{s("surface.footnote")}
            </p>
          </div>
        </div>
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
      status: [[T.mode, s("status.mode")], [T.brief, s("status.brief")], [T.reply, s("status.reply")], [T.coach, s("status.coach")], [T.feedback, s("status.feedback")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: T.mode, done: T.brief },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: T.brief, done: T.reply },
      ],
      blocks: [
        { at: T.reply, text: s("chat.reply"), wps: 20 },
        {
          at: T.offer,
          node: (t) => (
            <div className="flex flex-wrap gap-1.5">
              {OFFERS.map((o, i) => (
                <span key={o} className={cx("inline-flex h-8 items-center rounded-full border px-3 text-[12.5px] font-medium dm-t",
                  t >= T.pick && i === PICK ? "border-transparent bg-(--d-ink) text-(--d-on-ink)" : t >= T.pick ? "border-(--d-line) text-(--d-muted) dm-dim" : "border-(--d-line) bg-(--d-paper)",
                  i === PICK && t >= T.pick - 420 && t < T.pick + 100 && "edu-tap")}>{o}</span>
              ))}
            </div>
          ),
        },
        { at: T.you1, node: () => <YouSay>{s("chat.you1")}</YouSay> },
        { at: T.coach, text: s("chat.coach"), wps: 20 },
        { at: T.quote, node: () => <SourceQuote source={s("chat.source")}>{s("chat.quote")}</SourceQuote> },
        { at: T.frame, text: s("chat.frame"), wps: 20 },
        { at: T.typeEnd, node: () => <YouSay>{THESIS}</YouSay> },
        {
          at: T.feedback,
          node: () => (
            <div className="rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-3 text-[12.5px] leading-[18px]">
              <p className="font-semibold">{s("feedback.title")}</p>
              <ul className="mt-1.5 flex flex-col gap-1">
                <li className="flex gap-1.5"><Ico name="check" size={13} stroke={2.4} className="mt-px shrink-0 text-(--d-success-text)" />{s("feedback.0")}</li>
                <li className="flex gap-1.5"><Ico name="check" size={13} stroke={2.4} className="mt-px shrink-0 text-(--d-success-text)" />{s("feedback.1")}</li>
                <li className="flex gap-1.5"><Ico name="arrow" size={13} className="mt-px shrink-0 text-(--d-iris) rtl:-scale-x-100" />{s("feedback.2")}</li>
              </ul>
            </div>
          ),
        },
      ],
      doneAt: T.done,
      doneLabel: s("doneLabel"),
    },
  };
});
