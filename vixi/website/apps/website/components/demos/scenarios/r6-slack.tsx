/**
 * Round 6 Slack films: three combined workflows (the old slack.b / slack.c films stay in slack.tsx, the old a film
 * in scenes/slack.tsx). Every film chains calendar, weather/maps or Drive, memory, one approval that shows the exact
 * content, a real finale (book + pay, post + invite, share + ask) and a follow-through.
 */
import type { ReactNode } from "react";
import { localized } from "../i18n";
import { AppTile, Ico } from "../icons";
import { ApprovalCard, HUES, Person, ResultCard, cx, sendAt } from "../kit";
import { HOLD } from "../scenes/types";
import { pills } from "./code-cart";
import { scenarioMeta } from "./meta";
import { RAction, REEL_ACT, RCard } from "./reel-kit";
import { Banner, DayCompare, Forecast, MemNote, PlaceList, Workbench, type WbView } from "./r6-kit";
import { ChannelSurface } from "./surfaces";
import type { ScenarioScene } from "./types";

const Quote = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="mt-2">
    <p className="mb-0.5 text-[11px] font-medium text-(--d-muted)">{label}</p>
    <p className="rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] leading-[18px]">{children}</p>
  </div>
);

const Score = ({ children }: { children: ReactNode }) => <span className="inline-flex items-center gap-1 rounded-full bg-(--d-mist) px-1.5 text-[10.5px] font-medium text-(--d-muted)">{children}</span>;

const Embed = ({ icon, title, sub }: { icon: string; title: string; sub: string }) => (
  <span className="mt-1 flex w-fit max-w-full items-center gap-2.5 rounded-xl border border-(--d-line) bg-(--d-cloud) py-1.5 pe-3 ps-2">
    <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-(--d-mist) text-(--d-muted)"><Ico name={icon} size={14} /></span>
    <span className="min-w-0 leading-tight"><span className="block truncate text-[12px] font-semibold">{title}</span><span className="block truncate text-[11px] text-(--d-muted)">{sub}</span></span>
  </span>
);

/* ---------- slack.b: client meeting with Maya ---------- */

export const slackB6 = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.r6.slack.b");
  const prompt = scenarioMeta("slack.b", tr).prompt;
  const S = sendAt(prompt);
  const B = { cal: S + 700, free: S + 2700, wx: S + 3800, wxLit: S + 4500, wxPick: S + 5700, mem: S + 5900, places: S + 6600, pick: S + 8500, choose: S + 9300, ask: S + 10300, allow: S + 14300, pay: S + 14500, booked: S + 16000, inv: S + 16500, maya: S + 18000, post: S + 18700, ada: S + 20000, ans: S + 20300, done: S + 22100 };
  const POST = s("postText");
  const DM = s("dm");
  const bold = (c: ReactNode) => <b>{c}</b>;
  const calNode = (t: number) => (
    <DayCompare t={t} title={s("cal.title")} sub={s("cal.sub")} start={9} end={13}
      cols={[
        { who: s("cal.you"), hue: HUES.ink, busy: [{ s: 9, e: 10, label: s("cal.busy.standup") }, { s: 11, e: 12, label: s("cal.busy.review") }] },
        { who: s("slack.maya"), hue: HUES.sky, busy: [{ s: 9, e: 10, label: s("cal.busy.team") }, { s: 12, e: 13, label: s("cal.busy.lunch") }] },
      ]}
      free={{ at: B.free, s: 10, e: 11, label: s("cal.free") }} booked={{ at: B.booked, s: 10, e: 11, label: s("cal.booked") }} />
  );
  const views: WbView[] = [
    { at: B.cal, key: "cal", app: "calendar", label: "Calendar", node: calNode },
    { at: B.wx, key: "wx", icon: "sun", label: "Weather", node: (t) => (
      <Forecast t={t} title={s("wx.title")} sub={s("wx.sub")} litAt={B.wxLit} pick={1} pickAt={B.wxPick} verdict={s("wx.verdict")} hours={{ label: s("wx.hours"), bars: [15, 55, 90, 85, 60, 25], marks: ["8", "10", "12", "2", "4", "6"] }}
        days={[0, 1, 2].map((i) => ({ d: s(`wx.days.${i}.d`), kind: (["sun", "rain", "cloud"] as const)[i], temp: s(`wx.days.${i}.t`), note: s(`wx.days.${i}.n`) }))} />
    ) },
    { at: B.places, key: "places", icon: "pin", label: "Maps", node: (t) => (
      <PlaceList t={t} title={s("places.title")} sub={s("places.sub")}
        places={[0, 1, 2].map((i) => ({ key: String(i), icon: "food", pin: ([[44, 36], [74, 28], [24, 50]] as [number, number][])[i], title: s(`places.list.${i}.t`), sub: s(`places.list.${i}.s`), at: B.places + 300 + i * 450, dimAt: i > 0 ? B.choose : undefined, pickAt: i === 0 ? B.choose : undefined,
          right: <span className="shrink-0 text-[11.5px] font-medium text-(--d-muted)">{s(`places.list.${i}.r`)}</span> }))}
        foot={{ at: B.booked, node: <Banner title={s("places.banner")} sub={s("places.bannerSub")} /> }} />
    ) },
    { at: B.booked, key: "cal", app: "calendar", label: "Calendar", node: calNode },
    { at: B.inv, key: "slack", app: "slack", label: "Slack", node: (t) => (
      <ChannelSurface t={t} title="# sales" sub={s("slack.members")}
        msgs={[
          { who: s("slack.ada"), hue: HUES.mint, time: "9:05", text: s("slack.m0"), dim: true },
          { who: s("slack.priya"), hue: HUES.rose, time: "9:31", text: s("slack.m1"), dim: true },
          { who: s("slack.you"), hue: HUES.ink, time: "11:40", at: B.post, tuti: true, react: { at: B.post + 900, text: <><Ico name="heart" size={11} className="text-(--d-danger-text)" />3</> },
            text: <>{POST}<Embed icon="calendar" title={s("slack.cardTitle")} sub={s("slack.cardSub")} /></> },
          { who: s("slack.ada"), hue: HUES.mint, time: "11:41", at: B.ada, text: s("slack.adaReply") },
        ]}
        composer={{ placeholder: s("slack.placeholder") }}
        sheet={{ at: B.inv, until: B.post, node: (t) => (
          <>
            <p className="flex items-center gap-2 text-[12px]"><Person name={s("slack.maya")} hue={HUES.sky} size={18} /><b>{s("slack.maya")}</b><span className="text-(--d-muted)">{s("slack.direct")}</span></p>
            <p className="mt-1.5 text-[12.5px] leading-[18px]">{DM}</p>
            {t >= B.maya && <p className="dm-rise mt-2 w-fit rounded-xl bg-(--d-mist) px-2.5 py-1.5 text-[12.5px]">{s.rich("slack.mayaReply", { b: bold })}</p>}
          </>
        ) }} />
    ) },
  ];
  return {
    app: "slack",
    appLabel: "Slack",
    duration: B.done + HOLD,
    Surface: ({ t }) => <Workbench t={t} views={views} />,
    chat: {
      prompt,
      status: [[B.cal, s("steps.cal.0")], [B.wx, s("steps.wx.0")], [B.places, s("steps.places.0")], [B.choose, s("steps.places.0")], [B.ask, tr("demos.ui.thinking")], [B.pay, s("steps.pay.0")], [B.booked, s("steps.inv.0")], [B.inv + 800, s("steps.post.0")]],
      steps: [],
      blocks: [
        { at: B.cal, node: pills([
          { running: s("steps.cal.0"), label: s("steps.cal.1"), at: B.cal, done: B.wx - 200 },
          { running: s("steps.wx.0"), label: s("steps.wx.1"), at: B.wx, done: B.mem },
        ]) },
        { at: B.mem, node: () => <MemNote label={tr("demos.r6.ui.remembered")} text={s("mem.text")} source={s("mem.source")} /> },
        { at: B.places, node: pills([{ running: s("steps.places.0"), label: s("steps.places.1"), at: B.places, done: B.pick }]) },
        { at: B.pick, text: s("pick"), wps: 20 },
        { at: B.ask, node: (t) => (
          <ApprovalCard t={t} at={B.ask} approveAt={B.allow} kind="Payment" title={s("approval.title")}
            rows={[[s("approval.table"), s("approval.tableValue")], [s("approval.deposit"), s("approval.depositValue")]]}
            allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <Quote label={s("approval.invite")}>{DM}</Quote>
            <Quote label={s("approval.post")}>{POST}</Quote>
          </ApprovalCard>
        ) },
        { at: B.pay, node: pills([
          { running: s("steps.pay.0"), label: s("steps.pay.1"), at: B.pay, done: B.booked },
          { running: s("steps.inv.0"), label: s("steps.inv.1"), at: B.booked, done: B.post },
          { running: s("steps.post.0"), label: s("steps.post.1"), at: B.post, done: B.ada },
        ]) },
        { at: B.ans, text: s("answer"), wps: 20 },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "slack", request: s("reel.request"),
      steps: [s("reel.steps.0"), s("reel.steps.1")],
      result: (dt) => (
        <RCard app="slack" kicker="# sales" title={s("reel.title")}>
          <RAction dt={dt} label={s("reel.action")} done={s("reel.actionDone")} />
          <p className={cx("mt-2 flex items-center gap-2 rounded-[14px] bg-(--d-mist) px-3 py-2 text-[13px] dm-t", dt >= REEL_ACT.at + 700 ? "translate-y-0 opacity-100" : "translate-y-1 opacity-0")}>
            <Person name={s("slack.maya")} hue={HUES.sky} size={22} /><span>{s.rich("reel.maya", { b: bold })}</span>
          </p>
        </RCard>
      ),
      read: 300,
    },
  };
});

/* ---------- slack.a: Sunday's hike with the group ---------- */

export const slackA6 = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.r6.slack.a");
  const prompt = scenarioMeta("slack.a", tr).prompt;
  const S = sendAt(prompt);
  const A = { read: S + 700, cal: S + 4200, free: S + 6000, wx: S + 7400, wxLit: S + 8100, wxPick: S + 9200, mem: S + 9500, trails: S + 10200, pick: S + 12000, ask: S + 12900, allow: S + 17000, post: S + 17200, inv: S + 18800, rem: S + 20200, poll: S + 18000, reply: S + 19600, ans: S + 21400, done: S + 23200 };
  const POST = s("postText");
  const lit = (i: number): [number, number] => [A.read + 300 + i * 700, A.read + 300 + (i + 1) * 700];
  const calNode = (t: number) => (
    <DayCompare t={t} title={s("cal.title")} sub={s("cal.sub")} start={8} end={13}
      cols={[
        { who: s("cal.you"), hue: HUES.ink, busy: [{ s: 12, e: 13, label: s("cal.busy.lunch") }] },
        { who: s("msgs.sam"), hue: HUES.violet, busy: [{ s: 12, e: 13, label: s("cal.busy.family") }] },
        { who: s("msgs.priya"), hue: HUES.rose, busy: [{ s: 8, e: 9, label: s("cal.busy.run") }] },
      ]}
      free={{ at: A.free, s: 9, e: 12, label: s("cal.free") }} booked={{ at: A.inv, s: 9, e: 12, label: s("cal.booked") }} />
  );
  const views: WbView[] = [
    { at: A.read, key: "slack", app: "slack", label: "Slack", node: (t) => (
      <ChannelSurface t={t} title="# friends" sub={s("slack.members")}
        msgs={[
          { who: s("msgs.sam"), hue: HUES.violet, time: "9:02", text: s("msgs.m0"), lit: lit(0) },
          { who: s("msgs.priya"), hue: HUES.rose, time: "9:20", text: s("msgs.m1"), lit: lit(1) },
          { who: s("msgs.dana"), hue: HUES.peach, time: "10:05", text: s("msgs.m2"), lit: lit(2) },
          { who: s("msgs.sam"), hue: HUES.violet, time: "10:11", text: s("msgs.m3"), lit: lit(3) },
        ]}
        composer={{ placeholder: s("slack.placeholder") }} />
    ) },
    { at: A.cal, key: "cal", app: "calendar", label: "Calendar", node: calNode },
    { at: A.wx, key: "wx", icon: "sun", label: "Weather", node: (t) => (
      <Forecast t={t} title={s("wx.title")} sub={s("wx.sub")} litAt={A.wxLit} pick={1} pickAt={A.wxPick} verdict={s("wx.verdict")} hours={{ label: s("wx.hours"), bars: [5, 5, 8, 10, 5, 5], marks: ["8", "10", "12", "2", "4", "6"] }}
        days={[0, 1, 2].map((i) => ({ d: s(`wx.days.${i}.d`), kind: (["rain", "sun", "cloud"] as const)[i], temp: s(`wx.days.${i}.t`), note: s(`wx.days.${i}.n`) }))} />
    ) },
    { at: A.trails, key: "trails", icon: "pin", label: "Trails", node: (t) => (
      <PlaceList t={t} title={s("trails.title")} sub={s("trails.sub")}
        places={[0, 1, 2].map((i) => ({ key: String(i), icon: "pin", pin: ([[40, 40], [76, 30], [22, 48]] as [number, number][])[i], title: s(`trails.list.${i}.t`), sub: s(`trails.list.${i}.s`), at: A.trails + 300 + i * 450, dimAt: i > 0 ? A.pick : undefined, pickAt: i === 0 ? A.pick : undefined,
          right: <span className="shrink-0 text-[11.5px] font-medium text-(--d-muted)">{s(`trails.list.${i}.r`)}</span> }))} />
    ) },
    { at: A.post, key: "slack", app: "slack", label: "Slack", node: (t) => (
      <ChannelSurface t={t} title="# friends" sub={s("slack.members")}
        msgs={[
          { who: s("msgs.sam"), hue: HUES.violet, time: "9:02", text: s("msgs.m0"), dim: true },
          { who: s("msgs.priya"), hue: HUES.rose, time: "9:20", text: s("msgs.m1"), dim: true },
          { who: s("msgs.dana"), hue: HUES.peach, time: "10:05", text: s("msgs.m2"), dim: true },
          { who: s("msgs.you"), hue: HUES.ink, time: "11:40", at: A.post, tuti: true, text: <>{POST}<Embed icon="calendar" title={s("trails.banner")} sub={s("slack.pollSub")} /></>,
            react: { at: A.poll, text: <><Ico name="heart" size={11} className="text-(--d-danger-text)" />4</> } },
          { who: s("msgs.priya"), hue: HUES.rose, time: "11:41", at: A.reply, text: s("msgs.priyaReply") },
        ]}
        composer={{ placeholder: s("slack.placeholder") }} />
    ) },
    { at: A.inv, key: "cal", app: "calendar", label: "Calendar", node: calNode },
  ];
  return {
    app: "slack",
    appLabel: "Slack",
    duration: A.done + HOLD,
    Surface: ({ t }) => <Workbench t={t} views={views} />,
    chat: {
      prompt,
      status: [[A.read, s("steps.read.0")], [A.cal, s("steps.cal.0")], [A.wx, s("steps.wx.0")], [A.trails, s("steps.trails.0")], [A.ask, tr("demos.ui.thinking")], [A.post, s("steps.post.0")], [A.inv, s("steps.inv.0")], [A.rem, s("steps.rem.0")]],
      steps: [],
      blocks: [
        { at: A.read, node: pills([
          { running: s("steps.read.0"), label: s("steps.read.1"), at: A.read, done: A.cal },
          { running: s("steps.cal.0"), label: s("steps.cal.1"), at: A.cal, done: A.wx },
          { running: s("steps.wx.0"), label: s("steps.wx.1"), at: A.wx, done: A.mem },
        ]) },
        { at: A.mem, node: () => <MemNote label={tr("demos.r6.ui.remembered")} text={s("mem.text")} source={s("mem.source")} /> },
        { at: A.trails, node: pills([{ running: s("steps.trails.0"), label: s("steps.trails.1"), at: A.trails, done: A.pick }]) },
        { at: A.pick, text: s("pick"), wps: 20 },
        { at: A.ask, node: (t) => (
          <ApprovalCard t={t} at={A.ask} approveAt={A.allow} kind="Post" title={s("approval.title")}
            rows={[[s("approval.meet"), s("approval.meetValue")], [s("approval.who"), s("approval.whoValue")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <Quote label={s("approval.post")}>{POST}</Quote>
          </ApprovalCard>
        ) },
        { at: A.post, node: pills([
          { running: s("steps.post.0"), label: s("steps.post.1"), at: A.post, done: A.inv },
          { running: s("steps.inv.0"), label: s("steps.inv.1"), at: A.inv, done: A.rem },
          { running: s("steps.rem.0"), label: s("steps.rem.1"), at: A.rem, done: A.ans },
        ]) },
        { at: A.ans, text: s("answer"), wps: 20 },
      ],
      doneAt: A.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "slack", request: s("reel.request"),
      steps: [s("reel.steps.0"), s("reel.steps.1")],
      result: (dt) => (
        <RCard app="slack" kicker="# friends" title={s("reel.title")}>
          <RAction dt={dt} label={s("reel.action")} done={s("reel.actionDone")} />
        </RCard>
      ),
    },
  };
});

/* ---------- slack.c: catch up on #launch and unblock it ---------- */

export const slackC6 = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.r6.slack.c");
  const prompt = scenarioMeta("slack.c", tr).prompt;
  const S = sendAt(prompt);
  const C = { read: S + 700, sum: S + 4300, mem: S + 6000, drive: S + 6900, pick: S + 9000, ask: S + 9800, allow: S + 14000, share: S + 14200, dm: S + 15600, marta: S + 17000, sam: S + 18200, rem: S + 17200, ans: S + 19200, done: S + 21000 };
  const DM = s("approval.dm");
  const lit = (i: number): [number, number] => [C.read + 300 + i * 520, C.read + 300 + (i + 1) * 520];
  const base = [
    { who: s("extra"), hue: HUES.mint, time: "8:20", text: s("msgs.e0") },
    { who: s("msgs.dana"), hue: HUES.peach, time: "8:45", text: s("msgs.e1") },
    { who: s("msgs.sam"), hue: HUES.violet, time: "9:02", text: s("msgs.e2") },
    { who: s("msgs.sam"), hue: HUES.violet, time: "9:10", text: s("msgs.m0") },
    { who: s("msgs.dana"), hue: HUES.peach, time: "9:40", text: s("msgs.m1") },
    { who: s("msgs.sam"), hue: HUES.violet, time: "10:02", text: s("msgs.m2") },
    { who: s("msgs.dana"), hue: HUES.peach, time: "10:05", text: s("msgs.m3") },
  ];
  const views: WbView[] = [
    { at: C.read, key: "slack", app: "slack", label: "Slack", node: (t) => (
      <ChannelSurface t={t} title="# launch" sub={s("slack.members")}
        msgs={base.map((m, i) => ({ ...m, lit: lit(i), dim: t >= C.sum }))}
        composer={{ placeholder: s("slack.placeholder") }} />
    ) },
    { at: C.drive, key: "drive", app: "drive", label: "Drive", node: (t) => (
      <PlaceList t={t} title={s("drive.title")} sub={s("drive.sub")}
        places={[0, 1, 2].map((i) => ({ key: String(i), icon: "file", title: s(`drive.files.${i}.t`), sub: s(`drive.files.${i}.s`), at: C.drive + 300 + i * 450, dimAt: i > 0 ? C.pick : undefined, pickAt: i === 0 ? C.pick : undefined,
          right: <span className="shrink-0 text-[11.5px] font-medium text-(--d-muted)">{s(`drive.files.${i}.r`)}</span> }))}
        foot={{ at: C.share + 1200, node: <Banner title={s("drive.banner")} sub={s("drive.bannerSub")} /> }} />
    ) },
    { at: C.dm, key: "slack", app: "slack", label: "Slack", node: (t) => (
      <ChannelSurface t={t} title="# launch" sub={s("slack.members")}
        msgs={[
          ...base.map((m) => ({ ...m, dim: true })),
          { who: s("msgs.marta"), hue: HUES.rose, time: "11:02", at: C.marta, text: s("msgs.marta1") },
          { who: s("msgs.sam"), hue: HUES.violet, time: "11:04", at: C.sam, text: s("msgs.sam1"), react: { at: C.sam + 800, text: <><Ico name="check" size={11} className="text-(--d-success-text)" />3</> } },
          { who: s("msgs.you"), hue: HUES.ink, time: "11:05", at: C.sam + 900, tuti: true, text: s("msgs.you1") },
        ]}
        composer={{ placeholder: s("slack.placeholder") }}
        sheet={{ at: C.dm, until: C.marta, node: () => (
          <>
            <p className="flex items-center gap-2 text-[12px]"><Person name={s("msgs.marta")} hue={HUES.rose} size={18} /><b>{s("msgs.marta")}</b><span className="text-(--d-muted)">{s("slack.direct")}</span></p>
            <p className="mt-1.5 text-[12.5px] leading-[18px]">{DM}</p>
          </>
        ) }} />
    ) },
  ];
  return {
    app: "slack",
    appLabel: "Slack",
    duration: C.done + HOLD,
    Surface: ({ t }) => <Workbench t={t} views={views} />,
    chat: {
      prompt,
      status: [[C.read, s("steps.read.0")], [C.sum, tr("demos.ui.thinking")], [C.drive, s("steps.drive.0")], [C.ask, tr("demos.ui.thinking")], [C.share, s("steps.share.0")], [C.dm, s("steps.dm.0")], [C.rem, s("steps.rem.0")]],
      steps: [],
      blocks: [
        { at: C.read, node: pills([{ running: s("steps.read.0"), label: s("steps.read.1"), at: C.read, done: C.sum }]) },
        { at: C.sum, node: () => (
          <ResultCard icon={<AppTile app="slack" size={30} />} title={s("summary.title")}>
            <dl className="mt-2 divide-y divide-(--d-line) text-[12.5px]">
              {([["check", s("summary.done"), false], ["check", s("summary.done2"), false], ["issue", s("summary.blocked"), true], ["clock", s("summary.next"), false]] as const).map(([ic, tx, bad]) => (
                <div key={tx} className={cx("flex items-center gap-2 py-1.5", bad && "font-medium text-(--d-warn-text)")}><Ico name={ic} size={13} className="shrink-0" />{tx}</div>
              ))}
            </dl>
          </ResultCard>
        ) },
        { at: C.mem, node: () => <MemNote label={tr("demos.r6.ui.remembered")} text={s("mem.text")} source={s("mem.source")} /> },
        { at: C.drive, node: pills([{ running: s("steps.drive.0"), label: s("steps.drive.1"), at: C.drive, done: C.pick }]) },
        { at: C.pick, text: s("pick"), wps: 20 },
        { at: C.ask, node: (t) => (
          <ApprovalCard t={t} at={C.ask} approveAt={C.allow} kind="Message" title={s("approval.title")}
            rows={[[s("approval.share"), s("approval.shareValue")], [s("approval.ask"), s("approval.askValue")], [s("approval.remind"), s("approval.remindValue")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <Quote label={s("approval.ask")}>{DM}</Quote>
          </ApprovalCard>
        ) },
        { at: C.share, node: pills([
          { running: s("steps.share.0"), label: s("steps.share.1"), at: C.share, done: C.dm },
          { running: s("steps.dm.0"), label: s("steps.dm.1"), at: C.dm, done: C.rem },
          { running: s("steps.rem.0"), label: s("steps.rem.1"), at: C.rem, done: C.ans },
        ]) },
        { at: C.ans, text: s("answer"), wps: 20 },
      ],
      doneAt: C.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "slack", request: s("reel.request"),
      steps: [s("reel.steps.0"), s("reel.steps.1")],
      result: (dt) => (
        <RCard app="slack" kicker="# launch" title={s("reel.title")}>
          <RAction dt={dt} label={s("reel.action")} done={s("reel.actionDone")} />
        </RCard>
      ),
    },
  };
});

export { Score };
