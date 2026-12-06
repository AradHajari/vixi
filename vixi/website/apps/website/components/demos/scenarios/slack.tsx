import { localized } from "../i18n";
import { AppTile, Ico } from "../icons";
import { ApprovalCard, HUES, Person, ResultCard, sendAt } from "../kit";
import { HOLD } from "../scenes/types";
import { scenarioMeta } from "./meta";
import { RAction, REEL_ACT, RCard } from "./reel-kit";
import { ChannelSurface, Mention } from "./surfaces";
import type { ScenarioScene } from "./types";

/* ---------- slack.b: client meeting: calendars, rain, indoor café, pay deposit, invite, post ---------- */

export const slackB = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.slack.b");
  const pB = scenarioMeta("slack.b", tr).prompt;
  const SB = sendAt(pB);
  const B = { read: SB + 700, draft: SB + 1700, type: SB + 1900, approve: SB + 3700, allow: SB + 5700, posted: SB + 5900, dm: SB + 6500, kenji: SB + 7700, reply: SB + 7900, done: SB + 9300 };
  const POST_B = s("post");
  const DM_B = s("dm");
  const kenji = s("kenji");
  const b = (c: React.ReactNode) => <b>{c}</b>;
  return {
    app: "slack",
    appLabel: "Slack",
    duration: B.done + HOLD,
    Surface: ({ t }) => (
      <ChannelSurface t={t} title="# sales" sub={s("surface.members")}
        msgs={[
          { who: s("msgs.0.who"), hue: HUES.mint, time: "9:05", text: s("msgs.0.text"), dim: true },
          { who: s("msgs.0.who"), hue: HUES.mint, time: "9:31", text: s("msgs.1.text"), dim: true },
          { who: s("msgs.2.who"), hue: HUES.rose, time: "10:12", text: s("msgs.2.text") },
          { who: s("you"), hue: HUES.ink, time: "11:40", text: POST_B, at: B.posted, tuti: true, react: { at: B.posted + 900, text: <><Ico name="heart" size={11} className="text-(--d-danger-text)" />3</> } },
        ]}
        composer={{ placeholder: s("surface.placeholder"), text: POST_B, typeAt: B.type, until: B.posted }}
        sheet={{ at: B.dm, node: (t) => (
          <>
            <p className="flex items-center gap-2 text-[12px]"><Person name={kenji} hue={HUES.sky} size={18} /><b>{kenji}</b><span className="text-(--d-muted)">{s("surface.direct")}</span></p>
            <p className="mt-1.5 flex items-start gap-1.5 text-[12.5px] leading-[18px]"><span>{DM_B}</span></p>
            {t >= B.kenji && <p className="dm-rise mt-2 w-fit rounded-xl bg-(--d-mist) px-2.5 py-1.5 text-[12.5px]">{s.rich("surface.kenjiReply", { b })}</p>}
          </>
        ) }}
      />
    ),
    chat: {
      prompt: pB,
      status: [[B.read, s("status.read")], [B.draft, s("status.draft")], [B.approve, s("status.wait")], [B.allow, s("status.post")], [B.dm, s("status.dm")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: B.read, done: B.read + 500 },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: B.read + 500, done: B.draft },
        { running: s("steps.2.running"), label: s("steps.2.label"), at: B.draft, done: B.approve },
      ],
      blocks: [
        { at: B.approve, node: (t) => (
          <ApprovalCard t={t} at={B.approve} approveAt={B.allow} kind="Payment" title={s("approval.title")} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <p className="mt-2 rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] leading-[18px]">{DM_B}</p>
            <p className="mt-1.5 rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] leading-[18px]"># sales: {POST_B}</p>
          </ApprovalCard>
        ) },
        { at: B.reply, text: s("answer") },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "slack", request: s("reel.request"),
      steps: [s("reel.steps.0"), s("reel.steps.1"), s("reel.steps.2")],
      result: (dt) => (
        <RCard app="slack" kicker="# sales" title={s("reel.title")}>
          <RAction dt={dt} label={s("reel.action")} done={s("reel.actionDone")} />
          <p className={`mt-2 flex items-center gap-2 rounded-[14px] bg-(--d-mist) px-3 py-2 text-[13px] dm-t ${dt >= REEL_ACT.at + 700 ? "translate-y-0 opacity-100" : "translate-y-1 opacity-0"}`}>
            <Person name={kenji} hue={HUES.sky} size={22} /><span>{s.rich("reel.kenji", { b })}</span>
          </p>
        </RCard>
      ),
      read: 300,
    },
  };
});

/* ---------- slack.c: find a decision and share it ---------- */

export const slackC = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.slack.c");
  const pC = scenarioMeta("slack.c", tr).prompt;
  const SC = sendAt(pC);
  const C = { search: SC + 700, open: SC + 1500, summary: SC + 3500, approve: SC + 4700, allow: SC + 6700, sent: SC + 6900, reply: SC + 7100, done: SC + 8500 };
  const lit = (i: number): [number, number] => [C.open + 200 + i * 650, C.open + 200 + (i + 1) * 650];
  const SUM_C = s("summary");
  const hugo = s("hugo");
  const yuki = s("yuki");
  const marta = s("marta");
  const mention = (c: React.ReactNode) => <Mention>{c}</Mention>;
  return {
    app: "slack",
    appLabel: "Slack",
    duration: C.done + HOLD,
    Surface: ({ t }) => (
      <ChannelSurface t={t} title={t >= C.open ? s("surface.thread") : s("surface.search")} sub={t >= C.open ? s("surface.date") : undefined}
        msgs={t < C.open ? [
          { who: hugo, hue: HUES.violet, time: s("results.0.time"), text: s.rich("results.0.text", { m: mention }), dim: t < C.search },
          { who: yuki, hue: HUES.peach, time: s("results.1.time"), text: s.rich("results.1.text", { m: mention }), dim: true },
          { who: s("ada"), hue: HUES.mint, time: s("results.2.time"), text: s.rich("results.2.text", { m: mention }), dim: true },
        ] : [
          { who: hugo, hue: HUES.violet, time: s("thread.0.time"), text: s("thread.0.text"), lit: lit(0) },
          { who: yuki, hue: HUES.peach, time: "10:31", text: s("thread.1.text"), lit: lit(1) },
          { who: hugo, hue: HUES.violet, time: "10:40", text: s("thread.2.text"), lit: lit(2) },
          { who: hugo, hue: HUES.violet, time: "11:02", text: s("thread.3.text"), lit: [lit(3)[0], C.approve] },
        ]}
        composer={{ placeholder: s("surface.placeholder") }}
        sheet={{ at: C.sent, node: () => (
          <>
            <p className="flex items-center gap-2 text-[12px]"><Person name={marta} hue={HUES.rose} size={18} /><b>{marta}</b><span className="text-(--d-muted)">{s("surface.direct")}</span><span className="ms-auto text-[11px] text-(--d-success-text)">{s("surface.sent")}</span></p>
            <p className="mt-1.5 text-[12.5px] leading-[18px]">{SUM_C}</p>
            <p className="mt-1 flex items-center gap-1 text-[11.5px] text-(--d-iris)"><Ico name="link" size={11} />{s("surface.link")}</p>
          </>
        ) }}
      />
    ),
    chat: {
      prompt: pC,
      status: [[C.search, s("status.search")], [C.open, s("status.open")], [C.summary, s("status.summary")], [C.approve, s("status.wait")], [C.allow, s("status.send")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: C.search, done: C.open },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: C.open, done: C.summary },
      ],
      blocks: [
        { at: C.summary, text: SUM_C, wps: 22 },
        { at: C.approve, node: (t) => (
          <ApprovalCard t={t} at={C.approve} approveAt={C.allow} kind="Message" title={s("approval.title")}
            rows={[[s("approval.to"), marta], [s("approval.includesLabel"), s("approval.includes")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <p className="mt-2 rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] leading-[18px]">{SUM_C}</p>
          </ApprovalCard>
        ) },
        { at: C.reply, node: () => <ResultCard icon={<AppTile app="slack" size={30} />} title={s("result.title")} sub={s("result.sub")} /> },
      ],
      doneAt: C.done,
      doneLabel: s("doneLabel"),
    },
  };
});
