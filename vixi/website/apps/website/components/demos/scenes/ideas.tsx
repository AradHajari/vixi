import { Ico } from "../icons";
import { ActButton, ApprovalCard, Chip, cx, sendAt } from "../kit";
import { PlanBoard, PlanChatBlock, planCues, type PlanCopy, type PlanLook } from "../plan-board";
import { useT } from "@vixi/ui/components/i18n/provider";
import { localized } from "../i18n";
import { scenarioMeta } from "../scenarios/meta";
import { HOLD, type Scene } from "./types";


/** The four ideas' look; their copy is demos.scenes.ideas.ideas.<i> (title, body, cta). */
export const IDEAS = [
  { icon: "heart", tone: "#1db46f" },
  { icon: "bolt", tone: "#7b6cf2" },
  { icon: "sun", tone: "#f08a4b" },
  { icon: "play", tone: "#3aa6ee" },
];

export function IdeaCard({ i, t, pressAt, workingAt, compact }: { i: number; t: number; pressAt: number; workingAt: number; compact?: boolean }) {
  const tr = useT("demos.scenes.ideas");
  const idea = { ...IDEAS[i], title: tr(`ideas.${i}.title`), body: tr(`ideas.${i}.body`), cta: tr(`ideas.${i}.cta`) };
  const working = i === 0 && t >= workingAt;
  return (
    <div className={cx("flex gap-3 rounded-[16px] border bg-(--d-paper) dm-t", compact ? "items-center p-2.5" : "flex-col p-3.5 @3xl:p-4", working ? "dm-sel border-transparent" : "border-(--d-line)")}>
      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px]" style={{ color: idea.tone, background: `color-mix(in oklab, ${idea.tone} 13%, transparent)` }}>
        <Ico name={idea.icon} size={17} />
      </span>
      <div className="min-w-0 flex-1 leading-tight">
        <p className={cx("text-[13px] font-semibold", compact && "truncate")}>{idea.title}</p>
        <p className={cx("mt-0.5 text-[12px] text-(--d-muted)", compact && "truncate")}>{idea.body}</p>
      </div>
      <div className={cx(!compact && "mt-auto")}>
        {working ? <Chip tone="iris" className="dm-pop"><Ico name="check" size={10} stroke={2.6} />{tr("onIt")}</Chip> : (
          <ActButton t={t} at={i === 0 ? pressAt : undefined} tone="two" className="h-7 px-3 text-[12px]">{idea.cta}</ActButton>
        )}
      </div>
    </div>
  );
}

const LOOK: PlanLook = {
  contextSrc: "weather",
  tagSrc: ["weather", "chat", "memory", "memory", "chat"],
  hits: [[true, true, false, false, true], [true, true, true, true, true], [false, true, false, false, false]],
  icons: ["bolt", "food", "sun"],
  tones: ["#3aa6ee", "#1db46f", "#f08a4b"],
  best: 1,
};

export const ideas = localized((tr): Scene => {
const s = tr.sub("demos.scenes.ideas");
const prompt = scenarioMeta("ideas.a", tr).prompt;
const S = sendAt(prompt);
const copy = tr.raw<PlanCopy>("demos.scenes.ideas.board");
const T = planCues(S, copy.people.length, copy.tags.length);
const best = copy.spots[LOOK.best];

return {
  app: "ideas",
  appLabel: s("title"),
  duration: T.done + HOLD,
  Surface: ({ t }) => <PlanBoard t={t} copy={copy} look={LOOK} cues={T} title={s("title")} sub={s("sub")} date={s("date")} />,
  chat: {
    prompt,
    status: [[T.people, s("status.0")], [T.resolved, s("status.1")], [T.allow, s("status.2")]],
    steps: [{ label: s("steps.0"), at: T.tags[2], done: T.spots[0] }],
    blocks: [
      // The phone has no board beside the chat, so the criteria and the best pick appear in the thread.
      { at: T.best, only: "phone", node: (t: number) => <PlanChatBlock t={t} copy={copy} look={LOOK} cues={T} /> },
      // Book and pay the deposit with your OK; intro holds the card's title.
      {
        at: T.approve,
        node: (t: number) => (
          <ApprovalCard t={t} at={T.approve} approveAt={T.allow} kind="Payment" title={s("intro")}
            merchant={{ app: "ideas", name: best.title, sub: best.desc }} allowLabel={s("board.allow")} doneLabel={s("doneLabel")} />
        ),
      },
      { at: T.reply, text: s("answer") },
    ],
    doneAt: T.done,
    doneLabel: s("doneLabel"),
  },
};
});
