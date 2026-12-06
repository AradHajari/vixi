import { localized } from "../i18n";
import { ApprovalCard, sendAt } from "../kit";
import { PlanBoard, PlanChatBlock, planCues, type PlanCopy, type PlanLook } from "../plan-board";
import { HOLD } from "../scenes/types";
import { scenarioMeta } from "./meta";
import type { ScenarioScene } from "./types";

/* ---------- ideas.b: a surprise party ---------- */

const LOOK_B: PlanLook = {
  contextSrc: "calendar",
  tagSrc: ["chat", "memory", "memory", "chat"],
  hits: [[true, false, false, true], [true, true, true, true], [true, true, false, false]],
  icons: ["heart", "calendar", "sun"],
  tones: ["#f08a4b", "#7b6cf2", "#3aa6ee"],
  best: 1,
};

export const ideasB = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.ideas.b");
  const p = scenarioMeta("ideas.b", tr).prompt;
  const S = sendAt(p);
  const copy = tr.raw<PlanCopy & { rows: Array<{ k: string; v: string }> }>("demos.scenarios.ideas.b.board");
  const T = planCues(S, copy.people.length, copy.tags.length);
  return {
    app: "ideas",
    appLabel: s("appLabel"),
    duration: T.done + HOLD,
    Surface: ({ t }) => <PlanBoard t={t} copy={copy} look={LOOK_B} cues={T} title={s("appLabel")} sub={s("surface.sub")} date={s("surface.date")} />,
    chat: {
      prompt: p,
      status: [[T.people, s("status.scan")], [T.resolved, s("status.plan")], [T.best, s("status.found")], [T.allow, s("status.working")]],
      steps: [
        { running: s("steps.1.running"), label: s("steps.1.label"), at: T.people, done: T.resolved },
        { running: s("steps.0.running"), label: s("steps.0.label"), at: T.tags[1], done: T.spots[0] },
      ],
      blocks: [
        { at: T.best, only: "phone", node: (t) => <PlanChatBlock t={t} copy={copy} look={LOOK_B} cues={T} /> },
        // Pay for the room and the cake, then invite everyone; intro holds the card's title.
        { at: T.approve, node: (t) => (
          <ApprovalCard t={t} at={T.approve} approveAt={T.allow} kind="Payment" title={s("intro")}
            rows={copy.rows.map((r) => [r.k, r.v])} doneLabel={s("doneLabel")} />
        ) },
        { at: T.reply, text: s("answer") },
      ],
      doneAt: T.done,
      doneLabel: s("doneLabel"),
    },
  };
});

/* ---------- ideas.c: movie night ---------- */

const LOOK_C: PlanLook = {
  contextSrc: "weather",
  tagSrc: ["memory", "calendar", "maps", "memory"],
  hits: [[false, false, true, true], [true, true, true, true], [true, true, false, false]],
  icons: ["bolt", "play", "play"],
  tones: ["#f08a4b", "#e5484d", "#7b6cf2"],
  best: 1,
};

export const ideasC = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.ideas.c");
  const p = scenarioMeta("ideas.c", tr).prompt;
  const S = sendAt(p);
  const copy = tr.raw<PlanCopy>("demos.scenarios.ideas.c.board");
  const T = planCues(S, copy.people.length, copy.tags.length);
  return {
    app: "ideas",
    appLabel: s("appLabel"),
    duration: T.done + HOLD,
    Surface: ({ t }) => <PlanBoard t={t} copy={copy} look={LOOK_C} cues={T} title={s("appLabel")} sub={s("surface.sub")} date={s("surface.date")} />,
    chat: {
      prompt: p,
      status: [[T.people, s("status.scan")], [T.resolved, s("status.use")], [T.best, s("status.found")], [T.approve, s("status.wait")], [T.allow, s("status.cancel")]],
      steps: [
        { running: s("steps.1.running"), label: s("steps.1.label"), at: T.people, done: T.resolved },
        { running: s("steps.0.running"), label: s("steps.0.label"), at: T.tags[0], done: T.spots[0] },
      ],
      blocks: [
        { at: T.best, text: s("intro") },
        { at: T.best + 600, only: "phone", node: (t) => <PlanChatBlock t={t} copy={copy} look={LOOK_C} cues={T} /> },
        { at: T.approve, node: (t) => (
          <ApprovalCard t={t} at={T.approve} approveAt={T.allow} kind="Payment" title={s("approval.title")} rows={[[s("approval.savesLabel"), s("approval.saves")], [s("approval.movieLabel"), s("approval.movie")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ) },
        { at: T.reply, text: s("answer") },
      ],
      doneAt: T.done,
      doneLabel: s("doneLabel"),
    },
  };
});
