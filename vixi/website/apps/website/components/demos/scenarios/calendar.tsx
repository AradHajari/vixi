import { localized } from "../i18n";
import { Ico } from "../icons";
import { ApprovalCard, Chip, HUES, Person, cx, sendAt } from "../kit";
import { HOLD } from "../scenes/types";
import { scenarioMeta } from "./meta";
import { RAction, RCard } from "./reel-kit";
import { WeekSurface, type CalEv } from "./surfaces";
import type { ScenarioScene } from "./types";

/* ---------- calendar.b: the flight changed, so move tomorrow's 9am ---------- */

export const calendarB = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.calendar.b");
  const pB = scenarioMeta("calendar.b", tr).prompt;
  const SB = sendAt(pB);
  const B = { read: SB + 700, conflict: SB + 1700, theo: SB + 2500, approve: SB + 3600, allow: SB + 5600, land: SB + 5800, reply: SB + 6000, done: SB + 7400 };
  const flight = s("ev.flight");
  const review = s("ev.review");
  const EV_B: CalEv[] = [
    { d: 0, s: 7, e: 8, label: flight, sub: s("ev.flightSub"), kind: "flight" },
    { d: 0, s: 15, e: 16, label: review, sub: s("ev.reviewSub"), ghostAt: B.conflict, until: B.land + 200 },
    { d: 0, s: 12, e: 13, label: s("ev.lunch"), sub: s("ev.lunchSub") },
    { d: 0, s: 9.5, e: 10.5, label: s("ev.crit"), sub: s("ev.critSub") },
    { d: 0, s: 11, e: 12, label: "", kind: "busy", at: B.theo, until: B.land },
    { d: 0, s: 13, e: 14, label: "", kind: "busy", at: B.theo, until: B.land },
    { d: 0, s: 16, e: 17, label: review, sub: s("ev.movedSub"), kind: "new", at: B.land },
  ];
  return {
    app: "calendar",
    appLabel: s("appLabel"),
    duration: B.done + HOLD,
    Surface: ({ t }) => (
      <WeekSurface t={t} title={s("surface.title")} sub={s("surface.sub")} days={[s("surface.day")]} start={6} end={17} events={EV_B}
        right={<span className={cx("flex items-center gap-1.5 text-[11.5px] text-(--d-muted) dm-t", t >= B.theo ? "opacity-100" : "opacity-0")}><Person name={s("theo")} hue={HUES.violet} size={20} />{s("surface.theoCal")}</span>} />
    ),
    chat: {
      prompt: pB,
      status: [[B.read, s("status.read")], [B.conflict, s("status.conflict")], [B.theo, s("status.theo")], [B.approve, s("status.wait")], [B.allow, s("status.move")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: B.read, done: B.conflict },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: B.conflict, done: B.theo },
        { running: s("steps.2.running"), label: s("steps.2.label"), at: B.theo, done: B.approve },
      ],
      blocks: [
        { at: B.approve, node: (t) => (
          <ApprovalCard t={t} at={B.approve} approveAt={B.allow} kind="Calendar" title={s("approval.title")}
            rows={[[s("approval.timeLabel"), s("approval.time")], [s("approval.noteLabel"), s("approval.note")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ) },
        { at: B.reply, text: s("answer") },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "calendar", request: s("reel.request"),
      steps: [s("reel.steps.0"), s("reel.steps.1")],
      result: (dt) => (
        <RCard app="calendar" kicker={s("reel.kicker")} title={s("reel.title")}>
          <div className="mt-3 flex items-center gap-2.5 text-[14px]">
            <span className="rounded-lg bg-(--d-mist) px-2.5 py-1 tabular-nums text-(--d-muted) line-through">{s("reel.from")}</span>
            <Ico name="arrow" size={15} className="text-(--d-muted) rtl:-scale-x-100" />
            <span className="rounded-lg bg-(--d-ink) px-2.5 py-1 font-semibold tabular-nums text-(--d-on-ink)">{s("reel.to")}</span>
          </div>
          <RAction dt={dt} label={s("reel.action")} done={s("reel.actionDone")} />
        </RCard>
      ),
    },
  };
});

/* ---------- calendar.c: block focus time every morning ---------- */

export const calendarC = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.calendar.c");
  const pC = scenarioMeta("calendar.c", tr).prompt;
  const SC = sendAt(pC);
  const C = { read: SC + 700, wed: SC + 1900, ask: SC + 2700, add: SC + 5700, reply: SC + 7800, done: SC + 9400 };
  const days = tr.raw<string[]>("demos.scenarios.calendar.c.focusDays");
  const FOCUS: Array<[number, number, number, string]> = [[0, 8, 10, days[0]], [1, 8, 10, days[1]], [2, 10, 12, days[2]], [3, 8, 10, days[3]], [4, 8, 10, days[4]]];
  const addAt = (i: number) => C.add + i * 320;
  const standup = s("ev.standup");
  const EV_C: CalEv[] = [
    { d: 0, s: 10.5, e: 11, label: standup }, { d: 1, s: 10.5, e: 11, label: standup }, { d: 3, s: 10.5, e: 11, label: standup },
    { d: 2, s: 8.5, e: 9.5, label: s("ev.hiring"), sub: s("ev.hiringSub") },
    { d: 1, s: 11.5, e: 12.5, label: s("ev.oneOnOne") },
    { d: 4, s: 10.5, e: 11.5, label: s("ev.demoDay") },
    ...FOCUS.map(([d, st, e], i) => ({ d, s: st, e, label: s("ev.focus"), sub: s("ev.focusSub", { from: st > 9 ? "10" : "8", to: e > 11 ? "12" : "10" }), kind: "focus" as const, at: addAt(i) })),
  ];
  return {
    app: "calendar",
    appLabel: s("appLabel"),
    duration: C.done + HOLD,
    Surface: ({ t }) => (
      <WeekSurface t={t} title={s("surface.title")} sub={s("surface.sub")} days={tr.raw<string[]>("demos.scenarios.calendar.c.surface.days")} start={7} end={13} events={EV_C}
        band={{ at: C.read, s: 7, e: 7.5, label: s("surface.band") }}
        right={<span className={cx("text-[11.5px] tabular-nums text-(--d-muted) dm-t", t >= C.add ? "opacity-100" : "opacity-0")}>{s("surface.hours", { hours: FOCUS.filter((_, i) => t >= addAt(i)).length * 2 })}</span>} />
    ),
    chat: {
      prompt: pC,
      status: [[C.read, s("status.read")], [C.wed, s("status.wed")], [C.ask, s("status.ask")], [C.add, s("status.add")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: C.read, done: C.wed },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: C.wed, done: C.ask },
        { running: s("steps.2.running"), label: s("steps.2.label"), at: C.add, done: addAt(4) + 300 },
      ],
      blocks: [
        // Smart mode: your own calendar is low risk, so Vixi goes ahead after a short countdown you can undo.
        { at: C.ask, node: (t) => (
          <ApprovalCard t={t} at={C.ask} approveAt={C.add} mode="smart" smartVerb={s("approval.smartVerb")} kind="Calendar" title={s("approval.title")}
            rows={[[s("approval.rows.0.0"), s("approval.rows.0.1")], [s("approval.rows.1.0"), s("approval.rows.1.1")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ) },
        { at: C.add + 200, only: "phone", node: (t) => (
          <div className="flex flex-wrap gap-1.5">
            {FOCUS.map(([, st, , day], i) => (t >= addAt(i) ? <Chip key={day} tone="iris" className="dm-pop"><Ico name="calendar" size={10} />{s("chip", { day, range: st > 9 ? "10–12" : "8–10" })}</Chip> : null))}
          </div>
        ) },
        { at: C.reply, text: s("answer") },
      ],
      doneAt: C.done,
      doneLabel: s("doneLabel"),
    },
  };
});
