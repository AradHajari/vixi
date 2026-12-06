/**
 * Round 6 email films (the old email.b / email.c stay in email.tsx, the old a film in scenes/email.tsx):
 * a: catch up after a week off (inbox sorted, VIP memory, two drafts shown before Send, calendar follow-through),
 * b: find 20 coffee shops and email the owners (maps, CRM check, one email shown before 12 are sent, follow-ups),
 * c: chase unpaid invoices (invoice table, replies checked, reminders shown before Send, calendar + #ops).
 */
import type { ReactNode } from "react";
import { localized } from "../i18n";
import { Ico } from "../icons";
import { ApprovalCard, HUES, sendAt } from "../kit";
import { HOLD } from "../scenes/types";
import { pills } from "./code-cart";
import { scenarioMeta } from "./meta";
import { RAction, RCard } from "./reel-kit";
import { Banner, DataTable, MailBoard, MemNote, PlaceList, Status, Workbench, type BoardRow, type TRow, type WbView } from "./r6-kit";
import type { ScenarioScene } from "./types";

const Quote = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="mt-2">
    <p className="mb-0.5 text-[11px] font-medium text-(--d-muted)">{label}</p>
    <p className="line-clamp-3 rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] leading-[18px]">{children}</p>
  </div>
);

/* ---------- email.a: catch up after a week off ---------- */

export const emailA6 = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.r6.email.a");
  const prompt = scenarioMeta("email.a", tr).prompt;
  const S = sendAt(prompt);
  const A = { scan: S + 700, sorted: S + 3200, mem: S + 4600, read: S + 5400, cal: S + 7600, draft: S + 9000, c2: S + 12400, ask: S + 15600, allow: S + 19400, send: S + 19600, add: S + 21000, brief: S + 22600, done: S + 24200 };
  const ALEX = s("compose.alexText");
  const MOM = s("compose.momText");
  const tag = (label: string, tone: "iris" | "plain" | "warn" | "success") => ({ at: A.sorted + 300, label, tone });
  const rows: BoardRow[] = [
    { key: "0", from: s("rows.0.f"), subj: s("rows.0.s"), time: s("rows.0.t"), hue: HUES.violet, unread: true, star: true, tag: tag(s("tags.need"), "iris"), litAt: [A.read, A.read + 1300] },
    { key: "1", from: s("rows.1.f"), subj: s("rows.1.s"), time: s("rows.1.t"), hue: HUES.sky, doneAt: A.sorted + 300, tag: tag(s("tags.archived"), "plain") },
    { key: "2", from: s("rows.2.f"), subj: s("rows.2.s"), time: s("rows.2.t"), hue: HUES.rose, unread: true, star: true, tag: tag(s("tags.need"), "iris"), litAt: [A.read + 1300, A.read + 2600] },
    { key: "3", from: s("rows.3.f"), subj: s("rows.3.s"), time: s("rows.3.t"), hue: HUES.sand, tag: tag(s("tags.fyi"), "plain") },
    { key: "4", from: s("rows.4.f"), subj: s("rows.4.s"), time: s("rows.4.t"), hue: HUES.mint, unread: true, tag: tag(s("tags.need"), "iris"), litAt: [A.read + 2600, A.read + 3900] },
    { key: "5", from: s("rows.5.f"), subj: s("rows.5.s"), time: s("rows.5.t"), hue: HUES.peach, doneAt: A.sorted + 300, tag: tag(s("tags.archived"), "plain") },
    { key: "6", from: s("rowsMore.0.f"), subj: s("rowsMore.0.s"), time: s("rowsMore.0.t"), hue: HUES.sky, tag: tag(s("tags.fyi"), "plain") },
    { key: "7", from: s("rowsMore.1.f"), subj: s("rowsMore.1.s"), time: s("rowsMore.1.t"), hue: HUES.violet, doneAt: A.sorted + 300, tag: tag(s("tags.archived"), "plain") },
    { key: "8", from: s("rowsMore.2.f"), subj: s("rowsMore.2.s"), time: s("rowsMore.2.t"), hue: HUES.mint, doneAt: A.sorted + 300, tag: tag(s("tags.archived"), "plain") },
  ];
  const views: WbView[] = [
    { at: A.scan, key: "gmail", app: "gmail", label: "Gmail", node: (t) => (
      <MailBoard t={t} label="Inbox" count={t >= A.sorted ? s("count.1") : s("count.0")} rows={rows}
        chips={[{ label: s("chips.0"), at: A.sorted, tone: "iris" }, { label: s("chips.1"), at: A.sorted + 500, tone: "plain" }, { label: s("chips.2"), at: A.sorted + 1000, tone: "plain" }]}
        composes={[
          { at: A.draft, until: A.c2, typeAt: A.draft + 500, to: s("compose.alexTo"), subject: s("compose.alexSubject"), text: ALEX, sentAt: A.allow, action: s("compose.send"), sentLabel: s("compose.sent") },
          { at: A.c2, until: A.send + 1700, typeAt: A.c2 + 500, to: s("compose.momTo"), subject: s("compose.momSubject"), text: MOM, sentAt: A.send, action: s("compose.send"), sentLabel: s("compose.sent") },
        ]} />
    ) },
    { at: A.add, key: "cal", app: "calendar", label: "Calendar", node: (t) => (
      <PlaceList t={t} title={s("cal.title")} sub={s("cal.sub")}
        places={[
          { key: "o0", icon: "calendar", title: s("cal.other.0.t"), sub: s("cal.other.0.s"), at: A.add },
          { key: "o1", icon: "calendar", title: s("cal.other.1.t"), sub: s("cal.other.1.s"), at: A.add },
          { key: "n0", icon: "calendar", title: s("cal.list.0.t"), sub: s("cal.list.0.s"), at: A.add + 700, pickAt: A.add + 700 },
          { key: "o2", icon: "calendar", title: s("cal.other.2.t"), sub: s("cal.other.2.s"), at: A.add },
          { key: "n1", icon: "calendar", title: s("cal.list.1.t"), sub: s("cal.list.1.s"), at: A.add + 1500, pickAt: A.add + 1500 },
        ]}
        foot={{ at: A.brief, node: <Banner title={s("steps.add.1")} sub={s("cal.sub")} /> }} />
    ) },
  ];
  return {
    app: "gmail",
    appLabel: "Gmail",
    duration: A.done + HOLD,
    Surface: ({ t }) => <Workbench t={t} views={views} />,
    chat: {
      prompt,
      status: [[A.scan, s("steps.scan.0")], [A.read, s("steps.read.0")], [A.cal, s("steps.cal.0")], [A.draft, s("steps.draft.0")], [A.ask, tr("demos.ui.thinking")], [A.send, s("steps.send.0")], [A.add, s("steps.add.0")]],
      steps: [],
      blocks: [
        { at: A.scan, node: pills([{ running: s("steps.scan.0"), label: s("steps.scan.1"), at: A.scan, done: A.mem }]) },
        { at: A.mem, node: () => <MemNote label={tr("demos.r6.ui.remembered")} text={s("mem.text")} source={s("mem.source")} /> },
        { at: A.read, node: pills([
          { running: s("steps.read.0"), label: s("steps.read.1"), at: A.read, done: A.cal },
          { running: s("steps.cal.0"), label: s("steps.cal.1"), at: A.cal, done: A.draft },
          { running: s("steps.draft.0"), label: s("steps.draft.1"), at: A.draft, done: A.ask },
        ]) },
        { at: A.ask - 600, text: s("pick"), wps: 20 },
        { at: A.ask, node: (t) => (
          <ApprovalCard t={t} at={A.ask} approveAt={A.allow} kind="Send" title={s("approval.title")}
            rows={[[s("approval.events"), s("approval.eventsValue")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <Quote label={s("approval.alex")}>{ALEX}</Quote>
            <Quote label={s("approval.mom")}>{MOM}</Quote>
          </ApprovalCard>
        ) },
        { at: A.send, node: pills([
          { running: s("steps.send.0"), label: s("steps.send.1"), at: A.send, done: A.add },
          { running: s("steps.add.0"), label: s("steps.add.1"), at: A.add, done: A.brief },
        ]) },
        { at: A.brief, text: s("brief"), wps: 18 },
      ],
      doneAt: A.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "gmail", request: s("reel.request"),
      steps: [s("reel.steps.0"), s("reel.steps.1")],
      result: (dt) => (
        <RCard app="gmail" kicker={s("reel.kicker")} title={s("reel.title")}>
          <RAction dt={dt} label={s("reel.action")} done={s("reel.actionDone")} note={s("reel.note")} />
        </RCard>
      ),
    },
  };
});

/* ---------- email.b: find coffee shops, email the owners ---------- */

export const emailB6 = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.r6.email.b");
  const prompt = scenarioMeta("email.b", tr).prompt;
  const S = sendAt(prompt);
  const B = { find: S + 700, crm: S + 4600, mem: S + 7600, draft: S + 8300, ask: S + 12800, allow: S + 16800, send: S + 17000, fu: S + 19400, ans: S + 21200, done: S + 22800 };
  const MAIL = s("compose.text");
  const known = [2, 4];
  const rows: TRow[] = [0, 1, 2, 3, 4, 5].map((i) => ({ key: String(i), at: B.crm + 400 + i * 350, dimAt: known.includes(i) ? B.crm + 3300 : undefined, cells: [s(`rows.${i}.0`), s(`rows.${i}.1`), null] }));
  const crmNode = (t: number) => (
    <DataTable t={t} title={s("crm.title")} sub={s("crm.sub")} right={t >= B.crm + 3000 ? <span className="dm-pop inline-flex rounded-full bg-(--d-iris-soft) px-2 py-0.5 text-[11px] font-medium text-(--d-iris-text)">{s("crm.chip")}</span> : undefined}
      cols={s.raw("crm.cols") as string[]} tpl="minmax(0,1.3fr) minmax(0,0.8fr) minmax(0,1fr)"
      rows={rows.map((r, i) => ({ ...r, cells: [r.cells[0], r.cells[1], known.includes(i)
        ? <Status key="s" t={t} steps={[[0, s("crm.known"), "plain"]]} />
        : <Status key="s" t={t} steps={[[0, s("crm.new"), "success"], [B.send + 600 + i * 150, s("crm.emailed"), "iris"], [B.fu, s("crm.follow"), "warn"]]} />] }))}
      foot={{ at: B.fu + 500, node: <Banner title={s("crm.banner")} sub={s("crm.bannerSub")} /> }} />
  );
  const sentRows: BoardRow[] = [0, 1, 2, 3, 4].map((i) => ({
    key: String(i), from: s(`mail.list.${i}.f`), subj: s(`mail.list.${i}.s`), time: "Now", hue: [HUES.sand, HUES.sky, HUES.mint, HUES.rose, HUES.violet][i], at: B.send + 500 + i * 380,
    tag: { at: B.send + 500 + i * 380, label: s("mail.sent"), tone: "success" },
  }));
  const views: WbView[] = [
    { at: B.find, key: "maps", icon: "pin", label: "Maps", node: (t) => (
      <PlaceList t={t} title={s("places.title")} sub={s("places.sub")}
        places={[0, 1, 2, 3, 4].map((i) => ({ key: String(i), icon: "store", pin: ([[20, 30], [42, 42], [66, 26], [78, 50], [32, 52]] as [number, number][])[i], title: s(`places.list.${i}.t`), sub: s(`places.list.${i}.s`), at: B.find + 300 + i * 450 }))}
        foot={{ at: B.find + 3000, node: <Banner tone="iris" icon={<Ico name="search" size={16} className="shrink-0 text-(--d-iris-text)" />} title={s("places.count")} sub={s("steps.find.1")} /> }} />
    ) },
    { at: B.crm, key: "crm", icon: "doc", label: "CRM", node: crmNode },
    { at: B.draft, key: "gmail", app: "gmail", label: "Gmail", node: (t) => (
      <MailBoard t={t} label={s("mail.label")} count={t >= B.send + 500 ? s("mail.count") : undefined} rows={sentRows}
        chips={[{ label: s("mail.chip"), at: B.send + 2300, tone: "success" }]}
        composes={[{ at: B.draft, until: B.send + 1700, typeAt: B.draft + 700, cps: 52, to: s("compose.to"), subject: s("compose.subject"), text: MAIL, sentAt: B.send, action: s("compose.send"), sentLabel: s("mail.sent") }]} />
    ) },
    { at: B.fu, key: "crm", icon: "doc", label: "CRM", node: crmNode },
  ];
  return {
    app: "gmail",
    appLabel: "Gmail",
    duration: B.done + HOLD,
    Surface: ({ t }) => <Workbench t={t} views={views} />,
    chat: {
      prompt,
      status: [[B.find, s("steps.find.0")], [B.crm, s("steps.crm.0")], [B.draft, s("steps.draft.0")], [B.ask, tr("demos.ui.thinking")], [B.send, s("steps.send.0")], [B.fu, s("steps.fu.0")]],
      steps: [],
      blocks: [
        { at: B.find, node: pills([
          { running: s("steps.find.0"), label: s("steps.find.1"), at: B.find, done: B.crm },
          { running: s("steps.crm.0"), label: s("steps.crm.1"), at: B.crm, done: B.mem },
        ]) },
        { at: B.mem, node: () => <MemNote label={tr("demos.r6.ui.remembered")} text={s("mem.text")} source={s("mem.source")} /> },
        { at: B.draft, node: pills([{ running: s("steps.draft.0"), label: s("steps.draft.1"), at: B.draft, done: B.ask }]) },
        { at: B.ask - 800, text: s("pick"), wps: 20 },
        { at: B.ask, node: (t) => (
          <ApprovalCard t={t} at={B.ask} approveAt={B.allow} kind="Send" title={s("approval.title")}
            rows={[[s("approval.to"), s("approval.toValue")], [s("approval.price"), s("approval.priceValue")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <Quote label={s("compose.subject")}>{MAIL}</Quote>
          </ApprovalCard>
        ) },
        { at: B.send, node: pills([
          { running: s("steps.send.0"), label: s("steps.send.1"), at: B.send, done: B.fu },
          { running: s("steps.fu.0"), label: s("steps.fu.1"), at: B.fu, done: B.ans },
        ]) },
        { at: B.ans, text: s("answer"), wps: 20 },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "gmail", request: s("reel.request"),
      steps: [s("reel.steps.0"), s("reel.steps.1")],
      result: (dt) => (
        <RCard app="gmail" kicker={s("reel.kicker")} title={s("reel.title")}>
          <RAction dt={dt} label={s("reel.action")} done={s("reel.actionDone")} note={s("reel.note")} />
        </RCard>
      ),
    },
  };
});

/* ---------- email.c: chase unpaid invoices ---------- */

export const emailC6 = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.r6.email.c");
  const prompt = scenarioMeta("email.c", tr).prompt;
  const S = sendAt(prompt);
  const C = { find: S + 700, check: S + 4800, mem: S + 7000, draft: S + 7800, c2: S + 11400, ask: S + 14600, allow: S + 18400, send: S + 18600, cal: S + 21000, post: S + 22600, ans: S + 24000, done: S + 25600 };
  const LENA = s("compose.lenaText");
  const OMAR = s("compose.omarText");
  const stat = (i: number, t: number): ReactNode => {
    if (i === 0 || i === 4) return <Status t={t} steps={[[0, s("inv.paid"), "success"]]} />;
    if (i === 3) return <Status t={t} steps={[[0, s("inv.grace"), "warn"], [C.check + 1600, s("inv.payFri"), "plain"]]} />;
    const days = i === 1 ? 12 : 10;
    return <Status t={t} steps={[[0, s("inv.late", { d: days }), "danger"], [C.send + 500, s("inv.reminded"), "iris"]]} />;
  };
  const invNode = (t: number) => (
    <DataTable t={t} title={s("inv.title")} sub={s("inv.sub")} right={t >= C.find + 3200 ? <span className="dm-pop inline-flex rounded-full bg-(--d-danger-soft) px-2 py-0.5 text-[11px] font-medium text-(--d-danger-text)">{s("inv.chip")}</span> : undefined}
      cols={s.raw("inv.cols") as string[]} tpl="minmax(0,1.3fr) minmax(0,0.7fr) minmax(0,1fr)"
      rows={[0, 1, 2, 3, 4].map((i) => ({ key: String(i), at: C.find + 400 + i * 400, litAt: i === 1 || i === 2 ? [C.find + 2400, C.find + 3600] as [number, number] : undefined, cells: [s(`inv.rows.${i}.0`), s(`inv.rows.${i}.1`), stat(i, t)] }))}
      foot={{ at: C.cal + 400, node: <Banner title={s("inv.banner")} sub={s("inv.bannerSub")} /> }} />
  );
  const mailRows: BoardRow[] = [
    { key: "0", from: s("mail.list.0.f"), subj: s("mail.list.0.s"), time: s("mail.list.0.t"), hue: HUES.sky, unread: true, litAt: [C.check + 800, C.check + 3000] },
    { key: "1", from: s("mail.list.1.f"), subj: s("mail.list.1.s"), time: s("mail.list.1.t"), hue: HUES.mint },
    { key: "2", from: s("mail.list.2.f"), subj: s("mail.list.2.s"), time: s("mail.list.2.t"), hue: HUES.rose },
  ];
  const views: WbView[] = [
    { at: C.find, key: "inv", icon: "receipt", label: s("inv.title"), node: invNode },
    { at: C.check, key: "gmail", app: "gmail", label: "Gmail", node: (t) => (
      <MailBoard t={t} label={s("mail.label")} count={s("mail.count")} rows={mailRows}
        composes={[
          { at: C.draft, until: C.c2, typeAt: C.draft + 500, to: s("compose.lenaTo"), subject: s("compose.lenaSubject"), text: LENA, sentAt: C.allow, action: s("compose.send"), sentLabel: s("compose.sent") },
          { at: C.c2, until: C.send + 1700, typeAt: C.c2 + 500, to: s("compose.omarTo"), subject: s("compose.omarSubject"), text: OMAR, sentAt: C.send, action: s("compose.send"), sentLabel: s("compose.sent") },
        ]} />
    ) },
    { at: C.send + 2200, key: "inv", icon: "receipt", label: s("inv.title"), node: invNode },
  ];
  return {
    app: "gmail",
    appLabel: "Gmail",
    duration: C.done + HOLD,
    Surface: ({ t }) => <Workbench t={t} views={views} />,
    chat: {
      prompt,
      status: [[C.find, s("steps.find.0")], [C.check, s("steps.check.0")], [C.draft, s("steps.draft.0")], [C.ask, tr("demos.ui.thinking")], [C.send, s("steps.send.0")], [C.cal, s("steps.cal.0")], [C.post, s("steps.post.0")]],
      steps: [],
      blocks: [
        { at: C.find, node: pills([
          { running: s("steps.find.0"), label: s("steps.find.1"), at: C.find, done: C.check },
          { running: s("steps.check.0"), label: s("steps.check.1"), at: C.check, done: C.mem },
        ]) },
        { at: C.mem, node: () => <MemNote label={tr("demos.r6.ui.remembered")} text={s("mem.text")} source={s("mem.source")} /> },
        { at: C.draft, node: pills([{ running: s("steps.draft.0"), label: s("steps.draft.1"), at: C.draft, done: C.ask }]) },
        { at: C.ask - 900, text: s("pick"), wps: 20 },
        { at: C.ask, node: (t) => (
          <ApprovalCard t={t} at={C.ask} approveAt={C.allow} kind="Send" title={s("approval.title")}
            rows={[[s("approval.lena"), "$640"], [s("approval.omar"), "$900"], [s("approval.skip"), s("approval.skipValue")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <Quote label={s("approval.lena")}>{LENA}</Quote>
          </ApprovalCard>
        ) },
        { at: C.send, node: pills([
          { running: s("steps.send.0"), label: s("steps.send.1"), at: C.send, done: C.cal },
          { running: s("steps.cal.0"), label: s("steps.cal.1"), at: C.cal, done: C.post },
          { running: s("steps.post.0"), label: s("steps.post.1"), at: C.post, done: C.ans },
        ]) },
        { at: C.ans, text: s("answer"), wps: 20 },
      ],
      doneAt: C.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "gmail", request: s("reel.request"),
      steps: [s("reel.steps.0"), s("reel.steps.1")],
      result: (dt) => (
        <RCard app="gmail" kicker={s("reel.kicker")} title={s("reel.title")}>
          <RAction dt={dt} label={s("reel.action")} done={s("reel.actionDone")} note={s("reel.note")} />
        </RCard>
      ),
    },
  };
});

