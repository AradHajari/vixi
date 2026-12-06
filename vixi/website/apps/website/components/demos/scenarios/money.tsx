/**
 * Round 6 rebuild of the money films, same story rules as the coding Compare take: a chain of apps on the surface
 * (chat, calendar, memory, search results, dashboards, email), an approval that shows the exact amount or content
 * (phone sheet with limit bar and Face ID, or the card in the thread), and a finish with follow-through.
 *
 *   payments.a  Book my flight to Mom’s birthday      (family chat, calendar, memory, flights, Face ID, calendar + chat)
 *   payments.b  Cancel unused subscriptions, pay bills (usage meters, Cancel/Keep, bills, Face ID, savings)
 *   payments.c  Split Saturday’s dinner                (receipt, chat, over-limit approve once, requests)
 *   shopping.a  Dinner party for six                   (RSVPs, diets from memory, menu, cart, delivery slot, order)
 *   shopping.b  Shopify restock                        (dashboard, low stock, supplier quote, order, #ops)
 *   shopping.c  Shopify customers + launch email       (segments, email preview, schedule, send to 250)
 *
 * The earlier versions stay in payments.tsx, shopping.tsx and scenes/{payments,shopping}.tsx (unused now).
 * Copy: demos.r6.{payments,shopping}.{a,b,c}.
 */
import type { ReactNode } from "react";
import { localized } from "../i18n";
import { AppTile, Ico } from "../icons";
import { ApprovalCard, Chip, HUES, Person, StepPill, cx, sendAt, type ChatStep } from "../kit";
import { HOLD } from "../scenes/types";
import { scenarioMeta } from "./meta";
import { RAction, RCard, RRows } from "./reel-kit";
import {
  ApprovalSheet, Badge, CalPanel, Check, Done, IconBadge, LineItems, ListPanel, MailCard, MemPanel, MoneyStage, SheetBehind, Spark, Stat, StockPanel, ThreadPanel,
  type CalDay, type Panel, type SheetSpec, type ThreadMsg,
} from "./money-ui";
import type { ScenarioScene } from "./types";
import type { Translator } from "@vixi/ui/lib/i18n/format";

/* ---------- shared bits ---------- */

type Pair = [string, string];
type SheetCopy = { question: string; sub: string; lines: Pair[]; limitLabel: string; limitNote: string; confirm: string; receiptLabel: string; amount: string; receiptRows: Pair[]; foot: string };
type Behind = { title: string; rows: Pair[]; dueLabel: string; due: string };
type Approval = { title: string; rows: Pair[]; allow: string; done: string };
type MemCopy = { title: string; sub: string; used: string; foot: string; rows: Array<[string, string, string]> };
type ChatCopy = { title: string; sub: string; msgs: Array<[string, string, string]>; tuti: string; by: string };
type Step = [string, string];

const PEOPLE: Record<string, string> = { Mom: HUES.rose, Jo: HUES.mint, Dad: HUES.sky, Priya: HUES.violet, Sam: HUES.peach, Dana: HUES.mint, Leo: HUES.sky, You: HUES.ink, Mia: HUES.sand };
const hue = (n: string) => PEOPLE[n] ?? HUES.sand;

function Pills({ steps, t }: { steps: ChatStep[]; t: number }) {
  return <ul className="flex flex-col items-start gap-0.5">{steps.filter((s) => t >= s.at).map((s) => <StepPill key={s.label} s={s} t={t} />)}</ul>;
}
const pills = (steps: ChatStep[]) => Object.assign((t: number): ReactNode => <Pills steps={steps} t={t} />, { __steps: steps });
const step = (s: Step, at: number, done: number): ChatStep => ({ running: s[0], label: s[1], at, done });

function sheetSpec(c: SheetCopy, pay: Translator, o: { before: number; amount: number; max: number; over?: boolean; app?: "card" | "store" }): SheetSpec {
  return {
    app: o.app ?? "card", question: c.question, sub: c.sub, lines: c.lines, card: "Visa •• 4242", confirm: c.confirm, cardLabel: pay("card"), notNow: pay("notNow"),
    faceLabel: pay("faceId"), signedLabel: pay("signed"), approveLabel: c.confirm,
    limit: { label: c.limitLabel, before: o.before, amount: o.amount, max: o.max, over: o.over, note: c.limitNote, usedFmt: (used, max) => pay("used", { used, max }) },
    receipt: { label: c.receiptLabel, amount: c.amount, rows: c.receiptRows, foot: c.foot },
  };
}

type PayT = { sheet: number; press: number; scan: number; signed: number; receipt: number };
/** The sheet timings after the phone shows up: tap, Face ID, signed, receipt. */
const payTimes = (sheet: number): PayT & { until: number } => ({ sheet, press: sheet + 4400, scan: sheet + 4700, signed: sheet + 6100, receipt: sheet + 7200, until: sheet + 8800 });

const mem = (c: MemCopy, from: number): { rows: Array<{ icon: string; k: string; v: string; litAt: number }> } => ({ rows: c.rows.map(([icon, k, v], i) => ({ icon, k, v, litAt: from + 400 + i * 450 })) });

function ThreadBubbles(c: ChatCopy, from: number, gap: number, lit: number[]): ThreadMsg[] {
  return c.msgs.map(([who, time, text], i) => ({ who, time, text, hue: hue(who), at: from + i * gap, lit: lit.includes(i) ? [from + i * gap + 800, from + c.msgs.length * gap + 1200] as [number, number] : undefined }));
}

/** Phone behind the sheet, as one wiring: stage + sheet. */
function stage(t: number, panels: Panel[], T: PayT & { until: number }, spec: SheetSpec, behind: Behind) {
  return (
    <MoneyStage t={t} panels={panels}
      phone={{ at: T.sheet, until: T.until, behind: <SheetBehind title={behind.title} rows={behind.rows} due={[behind.dueLabel, behind.due]} />, node: (tt, compact) => <ApprovalSheet t={tt} T={T} spec={spec} compact={compact} /> }} />
  );
}

/* ---------- small surfaces local to these films ---------- */

function ReceiptPanel({ t, c, at, each, eachAt }: { t: number; c: { venue: string; when: string; lines: Pair[]; total: Pair; each: Pair }; at: number; each?: boolean; eachAt?: number }) {
  const sub = c.lines.length - 2;
  return (
    <div className="flex h-full min-h-0 items-start justify-center overflow-hidden bg-(--d-mist) p-3 @3xl:p-5">
      <div className="dm-rise w-full max-w-[330px] rounded-[10px] border border-(--d-line) bg-(--d-paper) px-4 py-3 font-mono text-[11.5px] shadow-[var(--d-raise)] @3xl:text-[12.5px]">
        <p className="text-center font-sans text-[13px] font-semibold">{c.venue}</p>
        <p className="mb-2 text-center text-[10.5px] text-(--d-muted)">{c.when}</p>
        {c.lines.map(([a, b], i) => (
          <p key={a} className={cx("flex justify-between py-[2px] dm-t", i === sub && "mt-1 border-t border-dashed border-(--d-line) pt-1.5", t >= at + i * 260 ? "opacity-100" : "opacity-0")}><span className={i >= sub ? "text-(--d-muted)" : ""}>{a}</span><span className="tabular-nums">{b}</span></p>
        ))}
        <p className={cx("mt-1.5 flex justify-between border-t border-(--d-ink) pt-1.5 text-[13px] font-semibold dm-t", t >= at + c.lines.length * 260 ? "opacity-100" : "opacity-0")}><span>{c.total[0]}</span><span className="tabular-nums">{c.total[1]}</span></p>
        {each && (
          <p className={cx("mt-2 flex items-center justify-between rounded-lg px-2 py-1 font-sans text-[12px] font-medium dm-t", t >= (eachAt ?? 0) ? "dm-sel bg-(--d-iris-soft) text-(--d-iris-text) opacity-100" : "opacity-0")}><span>{c.each[0]}</span><span className="tabular-nums">{c.each[1]}</span></p>
        )}
      </div>
    </div>
  );
}

function GuestGrid({ t, c, from }: { t: number; c: { used: string; rows: Pair[] }; from: number }) {
  return (
    <div className="grid h-full grid-cols-2 content-start gap-2 p-2.5 @3xl:content-center @3xl:gap-3 @3xl:p-4">
      {c.rows.map(([name, diet], i) => {
        const shown = t >= from + i * 380;
        const veggie = diet !== "Eats anything";
        return (
          <div key={name} className={cx("flex items-center gap-2.5 rounded-[14px] border px-2.5 py-2 dm-t @3xl:py-5", shown ? "opacity-100" : "translate-y-2 opacity-0", veggie && shown ? "dm-sel border-transparent bg-(--d-cloud)" : "border-(--d-line)")}>
            <Person name={name} hue={hue(name)} size={30} />
            <div className="min-w-0 leading-tight"><p className="truncate text-[13px] font-semibold">{name}</p><p className={cx("truncate text-[11.5px]", veggie ? "text-(--d-iris-text)" : "text-(--d-muted)")}>{diet}</p></div>
          </div>
        );
      })}
    </div>
  );
}

function Merge({ children, on }: { children: ReactNode; on: boolean }) {
  return <span className={cx("rounded px-1 py-px text-[0.92em] dm-t", on ? "bg-(--d-success-soft) font-medium text-(--d-success-text)" : "bg-(--d-iris-soft) font-mono text-(--d-iris-text)")}>{children}</span>;
}

type DraftCopy = { to: string; toValue: string; subject: string; subjectValue: string; greet: string; body: string; offer: string; sign: string; cta: string; preview: string; name: string; scent: string };
function renderMerge(text: string, resolved: boolean, d: DraftCopy): ReactNode {
  return text.split(/(\{first_name\}|\{last_scent\})/).map((p, i) => p === "{first_name}" ? <Merge key={i} on={resolved}>{resolved ? d.name : p}</Merge> : p === "{last_scent}" ? <Merge key={i} on={resolved}>{resolved ? d.scent : p}</Merge> : <span key={i}>{p}</span>);
}

function EmailPanel({ t, d, at, previewAt }: { t: number; d: DraftCopy; at: number; previewAt: number }) {
  const resolved = t >= previewAt;
  const line = (k: number) => cx("dm-t", t >= at + k ? "opacity-100" : "translate-y-1 opacity-0");
  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-hidden p-2.5 @3xl:p-4">
      <dl className="divide-y divide-(--d-line) rounded-xl border border-(--d-line) px-3 text-[12px]">
        <div className="flex gap-3 py-1.5"><dt className="w-14 shrink-0 text-(--d-muted)">{d.to}</dt><dd className="truncate font-medium">{d.toValue}</dd></div>
        <div className="flex gap-3 py-1.5"><dt className="w-14 shrink-0 text-(--d-muted)">{d.subject}</dt><dd className="truncate font-medium">{d.subjectValue}</dd></div>
      </dl>
      <div className="relative min-h-0 flex-1 rounded-xl border border-(--d-line) bg-(--d-cloud) p-3 text-[12.5px] leading-[19px] @3xl:p-4 @3xl:text-[13.5px] @3xl:leading-[22px]">
        <span className={cx("absolute end-2 top-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium dm-t", resolved ? "bg-(--d-success-soft) text-(--d-success-text) opacity-100" : "opacity-0")}><Ico name="eye" size={10} />{d.preview}</span>
        <p className={cx("font-semibold", line(0))}>{renderMerge(d.greet, resolved, d)}</p>
        <p className={cx("mt-1.5", line(500))}>{renderMerge(d.body, resolved, d)}</p>
        <p className={cx("mt-1.5", line(1000))}>{d.offer}</p>
        <p className={cx("mt-2 inline-flex rounded-full bg-(--d-ink) px-3.5 py-1.5 text-[12px] font-medium text-(--d-on-ink)", line(1500))}>{d.cta}</p>
        <p className={cx("mt-2 text-(--d-muted)", line(1800))}>{d.sign}</p>
      </div>
    </div>
  );
}

function ScheduleBars({ t, c, at, pickAt, schedAt }: { t: number; c: { caption: string; bars: Array<[string, number]>; when: string; who: string; draft: string; scheduled: string }; at: number; pickAt: number; schedAt: number }) {
  const max = Math.max(...c.bars.map((b) => b[1]));
  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5 overflow-hidden p-2.5 @3xl:p-4">
      <div className="min-h-0 flex-1 rounded-[14px] border border-(--d-line) p-3">
        <p className="text-[11px] text-(--d-muted) @3xl:text-[11.5px]">{c.caption}</p>
        <div className="mx-auto mt-2 flex h-[calc(100%-22px)] min-h-[60px] max-w-[420px] items-end gap-2.5 @3xl:max-h-[230px] @3xl:gap-4">
          {c.bars.map(([l, v], i) => {
            const best = t >= pickAt && v === max;
            return (
              <div key={l} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
                <span className={cx("text-[11px] font-medium tabular-nums dm-t", t >= at + i * 250 ? "opacity-100" : "opacity-0", best ? "text-(--d-iris-text)" : "text-(--d-muted)")}>{v}%</span>
                <div className={cx("w-full rounded-t-lg dm-t", best ? "bg-(--d-iris)" : "bg-(--d-line)")} style={{ height: `${t >= at + i * 250 ? (v / max) * 78 : 4}%`, transition: "height .5s var(--d-ease), background .3s" }} />
                <span className="text-[10.5px] text-(--d-muted)">{l}</span>
              </div>
            );
          })}
        </div>
      </div>
      <div className="flex items-center gap-2.5 rounded-[14px] border border-(--d-line) px-3 py-2.5">
        <IconBadge name="calendar" />
        <div className="min-w-0 flex-1 leading-tight"><p className="truncate text-[13px] font-semibold">{c.when}</p><p className="truncate text-[11.5px] text-(--d-muted)">{c.who}</p></div>
        <Chip tone={t >= schedAt ? "success" : "plain"}>{t >= schedAt ? c.scheduled : c.draft}</Chip>
      </div>
    </div>
  );
}

function SlackPost({ t, at, channel, who, time, by, text }: { t: number; at: number; channel: string; who: string; time: string; by: string; text: string }) {
  if (t < at) return null;
  return (
    <div className="dm-rise rounded-[14px] border border-(--d-line) bg-(--d-paper) p-2.5 shadow-[var(--d-raise)]">
      <p className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-semibold text-(--d-muted)"><AppTile app="slack" size={18} />{channel}</p>
      <div className="flex gap-2.5">
        <Person name={who} hue={HUES.violet} size={30} />
        <div className="min-w-0 leading-tight">
          <p className="flex items-center gap-1.5 text-[12.5px]"><b>{who}</b><span className="rounded-full bg-(--d-mist) px-1.5 text-[10px] text-(--d-muted)">{by}</span><span className="text-[10.5px] text-(--d-muted)">{time}</span></p>
          <p className="mt-1 text-[12.5px] leading-[17px] @3xl:text-[13px] @3xl:leading-[18px]">{text}</p>
        </div>
      </div>
    </div>
  );
}

/* ============================== payments.a ============================== */

type PACopy = {
  appLabel: string; status: string[]; steps: Step[]; pick: string; sent: string; approval: Approval; answer: string; doneLabel: string; chat: ChatCopy;
  cal: { title: string; sub: string; free: string; days: Array<[string, string, string[], string]> }; mem: MemCopy;
  flights: { title: string; sub: string; rows: Array<[string, string, string]> }; sheet: SheetCopy; behind: Behind;
};

export const paymentsA = localized((tr): ScenarioScene => {
  const c = tr.raw<PACopy>("demos.r6.payments.a");
  const pay = tr.sub("demos.surfaces.pay");
  const prompt = scenarioMeta("payments.a", tr).prompt;
  const S = sendAt(prompt);
  const P = payTimes(S + 10200);
  const T = { chat: S + 500, cal: S + 2600, mem: S + 4400, fly: S + 6100, pick: S + 7900, text: S + 8700, calAdd: P.receipt + 600, tell: P.receipt + 2800, reply: P.receipt + 4600, done: P.receipt + 6000 };
  const steps = {
    chat: step(c.steps[0] as Step, T.chat, T.cal - 300), cal: step(c.steps[1] as Step, T.cal, T.mem - 300), mem: step(c.steps[2] as Step, T.mem, T.fly - 300), fly: step(c.steps[3] as Step, T.fly, T.pick + 600),
    add: step(c.steps[4] as Step, T.calAdd, T.tell - 200), tell: step(c.steps[5] as Step, T.tell, T.tell + 1500),
  };
  const days: CalDay[] = c.cal.days.map(([d, n, ev, add], i) => ({
    d, n, ev: [...ev.map((text) => ({ text })), ...(add ? [{ text: add, at: T.calAdd + i * 300, tone: "new" as const }] : [])],
    freeAt: i === 1 || i === 2 ? T.cal + 700 + i * 300 : undefined, freeUntil: T.calAdd,
  }));
  const thread: ThreadMsg[] = [
    ...ThreadBubbles(c.chat, T.chat + 100, 550, [0, 2]),
    { who: "You", hue: hue("You"), time: "", text: c.chat.tuti, at: T.tell + 200, me: true, by: c.chat.by },
  ];
  const sheet = sheetSpec(c.sheet, pay, { before: 60, amount: 320, max: 500 });
  const panels: Panel[] = [
    { key: "chat", at: T.chat, app: "whatsapp", title: c.chat.title, sub: c.chat.sub, node: (t) => <ThreadPanel t={t} msgs={thread} /> },
    { key: "cal", at: T.cal, app: "calendar", title: c.cal.title, sub: c.cal.sub, node: (t) => <CalPanel t={t} days={days} free={c.cal.free} /> },
    { key: "mem", at: T.mem, app: "memory", title: c.mem.title, sub: c.mem.sub, node: (t) => <MemPanel t={t} {...mem(c.mem, T.mem)} used={c.mem.used} foot={c.mem.foot} /> },
    { key: "fly", at: T.fly, app: "flights", title: c.flights.title, sub: c.flights.sub, node: (t) => (
      <ListPanel t={t} rows={c.flights.rows.map(([a, b, p], i) => ({
        key: a, at: T.fly + 200 + i * 300, lead: <IconBadge name="plane" />, title: a, sub: b, right: <b className="text-[14px] tabular-nums">{p}</b>,
        pickAt: i === 1 ? T.pick : undefined, dimAt: i !== 1 ? T.pick : undefined,
      }))} />
    ) },
    { key: "cal2", at: T.calAdd, app: "calendar", title: c.cal.title, sub: c.cal.sub, node: (t) => <CalPanel t={t} days={days} free={c.cal.free} /> },
    { key: "tell", at: T.tell, app: "whatsapp", title: c.chat.title, sub: c.chat.sub, node: (t) => <ThreadPanel t={t} msgs={thread} /> },
  ];
  return {
    app: "card", appLabel: c.appLabel, duration: T.done + HOLD,
    Surface: ({ t }) => stage(t, panels, P, sheet, c.behind),
    chat: {
      prompt,
      status: [[T.chat, c.status[0]], [T.cal, c.status[1]], [T.mem, c.status[2]], [T.fly, c.status[3]], [P.sheet, c.status[4]], [P.scan, c.status[5]], [P.signed, c.status[6]], [T.calAdd, c.status[7]], [T.tell, c.status[8]]],
      steps: [],
      blocks: [
        { at: T.chat, node: pills([steps.chat, steps.cal, steps.mem, steps.fly]) },
        { at: T.text, text: c.pick },
        { at: P.sheet + 400, text: c.sent },
        { at: P.sheet + 1000, only: "phone", node: (t) => (
          <ApprovalCard t={t} at={P.sheet + 1000} approveAt={P.press} kind="Payment" title={c.approval.title} rows={c.approval.rows} allowLabel={c.approval.allow} doneLabel={c.approval.done} />
        ) },
        { at: T.calAdd, node: pills([steps.add, steps.tell]) },
        { at: T.reply, text: c.answer },
      ],
      doneAt: T.done, doneLabel: c.doneLabel,
    },
  };
});

/* ============================== payments.b ============================== */

type PBCopy = {
  appLabel: string; status: string[]; steps: Step[]; text1: string; text2: string; sent: string; cancel: Approval; approval: Approval; answer: string; doneLabel: string;
  subs: { title: string; sub: string; labels: string[]; rows: Array<[string, string, string, number, number]> }; mem: MemCopy;
  bills: { title: string; sub: string; rows: Array<[string, string, string]>; balance: string; after: string };
  saved: { title: string; sub: string; rows: Pair[]; year: string }; sheet: SheetCopy; behind: Behind;
  reel?: unknown;
};

export const paymentsB2 = localized((tr): ScenarioScene => {
  const c = tr.raw<PBCopy>("demos.r6.payments.b");
  const pay = tr.sub("demos.surfaces.pay");
  const prompt = scenarioMeta("payments.b", tr).prompt;
  const S = sendAt(prompt);
  const P = payTimes(S + 13700);
  const T = { subs: S + 500, mem: S + 3000, text1: S + 4800, subs2: S + 5200, cancelAsk: S + 5400, cancelOk: S + 8000, bills: S + 10600, bal: S + 12000, text2: S + 13100, saved: P.receipt + 700, rent: P.receipt + 700, reply: P.receipt + 2800, done: P.receipt + 4200 };
  const steps = {
    scan: step(c.steps[0] as Step, T.subs, T.mem - 300), mem: step(c.steps[1] as Step, T.mem, T.text1 - 200), cancel: step(c.steps[2] as Step, T.cancelOk - 200, T.cancelOk + 1000),
    bills: step(c.steps[3] as Step, T.bills, T.bal - 200), bal: step(c.steps[4] as Step, T.bal, T.text2 - 100), rent: step(c.steps[5] as Step, T.rent, T.rent + 1400),
  };
  const [lCancel, lKeep, lDone] = c.subs.labels;
  const subsNode = (from: number, decided: boolean) => (t: number) => (
    <ListPanel t={t} rows={c.subs.rows.map(([n, price, used, meter, unused], i) => {
      const gone = unused === 1 && t >= T.cancelOk + 400 + i * 400;
      return {
        key: n, at: from + i * 300, lead: <Badge text={n.slice(0, 1)} />, title: <span className={cx(gone && "text-(--d-muted) line-through")}>{n}</span>,
        sub: (
          <span className="flex items-center gap-2"><span className="relative h-1 w-14 shrink-0 overflow-hidden rounded-full bg-(--d-line)"><span className={cx("absolute inset-y-0 start-0 rounded-full", unused ? "bg-(--d-warn)" : "bg-(--d-success)")} style={{ width: `${Math.max(6, meter * 100)}%` }} /></span><span className="truncate">{used}</span></span>
        ),
        right: (
          <span className="flex shrink-0 items-center gap-2"><span className="text-[12.5px] tabular-nums text-(--d-muted)">{price}</span>
            {gone ? <Chip tone="success"><Ico name="check" size={10} stroke={2.8} />{lDone}</Chip> : unused ? <Chip tone={decided ? "warn" : "plain"}>{lCancel}</Chip> : <Chip>{lKeep}</Chip>}</span>
        ),
        dimAt: gone ? 0 : undefined,
      };
    })} foot={decided && t >= T.cancelOk + 1400 ? <div className="hidden @3xl:block"><Done title={c.saved.year} /></div> : undefined} />
  );
  const spec = sheetSpec(c.sheet, pay, { before: 40, amount: 180, max: 500 });
  const panels: Panel[] = [
    { key: "subs", at: T.subs, app: "card", title: c.subs.title, sub: c.subs.sub, node: subsNode(T.subs, false) },
    { key: "mem", at: T.mem, app: "memory", title: c.mem.title, sub: c.mem.sub, node: (t) => <MemPanel t={t} {...mem(c.mem, T.mem)} used={c.mem.used} foot={c.mem.foot} /> },
    { key: "subs2", at: T.subs2, app: "card", title: c.subs.title, sub: c.subs.sub, node: subsNode(0, true) },
    { key: "bills", at: T.bills, app: "gmail", title: c.bills.title, sub: c.bills.sub, node: (t) => (
      <ListPanel t={t} rows={c.bills.rows.map(([n, due, amt], i) => ({ key: n, at: T.bills + 200 + i * 350, lead: <IconBadge name="receipt" />, title: n, sub: due, right: <b className="text-[14px] tabular-nums">{amt}</b> }))}
        foot={<p className={cx("flex items-center justify-between rounded-[14px] bg-(--d-mist) px-3 py-2 text-[12.5px] dm-t", t >= T.bal ? "opacity-100" : "opacity-0")}><span className="text-(--d-muted)">{c.bills.balance}</span><span className="font-medium text-(--d-success-text)">{c.bills.after}</span></p>} />
    ) },
    { key: "saved", at: T.saved, app: "card", title: c.saved.title, sub: c.saved.sub, node: (t) => (
      <ListPanel t={t} rows={c.saved.rows.map(([a, b], i) => ({ key: a, at: T.saved + 200 + i * 450, lead: <Check size={30} />, title: a, sub: b }))}
        foot={t >= T.saved + 1900 ? <Done title={c.saved.year} /> : undefined} />
    ) },
  ];
  return {
    app: "card", appLabel: c.appLabel, duration: T.done + HOLD,
    Surface: ({ t }) => stage(t, panels, P, spec, c.behind),
    chat: {
      prompt,
      status: [[T.subs, c.status[0]], [T.mem, c.status[1]], [T.cancelAsk, c.status[2]], [T.cancelOk, c.status[3]], [T.bills, c.status[4]], [T.bal, c.status[5]], [P.sheet, c.status[6]], [P.scan, c.status[7]], [P.signed, c.status[8]], [T.rent, c.status[9]]],
      steps: [],
      blocks: [
        { at: T.subs, node: pills([steps.scan, steps.mem]) },
        { at: T.text1, text: c.text1 },
        { at: T.cancelAsk, node: (t) => <ApprovalCard t={t} at={T.cancelAsk} approveAt={T.cancelOk} kind="Cancel" title={c.cancel.title} rows={c.cancel.rows} allowLabel={c.cancel.allow} doneLabel={c.cancel.done} /> },
        { at: T.cancelOk + 300, node: pills([steps.cancel, steps.bills, steps.bal]) },
        { at: T.text2, text: c.text2 },
        { at: P.sheet + 400, text: c.sent },
        { at: P.sheet + 1000, only: "phone", node: (t) => <ApprovalCard t={t} at={P.sheet + 1000} approveAt={P.press} kind="Payment" title={c.approval.title} rows={c.approval.rows} allowLabel={c.approval.allow} doneLabel={c.approval.done} /> },
        { at: T.rent, node: pills([steps.rent]) },
        { at: T.reply, text: c.answer },
      ],
      doneAt: T.done, doneLabel: c.doneLabel,
    },
    reel: {
      label: tr("demos.scenarios.payments.b.reel.label"), app: "card", request: tr("demos.scenarios.payments.b.reel.request"),
      steps: [tr("demos.scenarios.payments.b.reel.steps.0"), tr("demos.scenarios.payments.b.reel.steps.1")],
      result: (dt) => (
        <RCard app="card" kicker={tr("demos.scenarios.payments.b.reel.kicker")} title={tr("demos.scenarios.payments.b.reel.title")}>
          <RRows rows={[[c.cancel.rows[0][0], "$15/mo"], [c.cancel.rows[1][0], "$13/mo"], [c.approval.rows[3][0], "$180"]]} />
          <RAction dt={dt} label={tr("demos.scenarios.payments.b.reel.action")} done={tr("demos.scenarios.payments.b.reel.actionDone")} pending={{ label: tr("demos.scenarios.payments.b.reel.pending"), ms: 700 }} />
        </RCard>
      ),
      read: 900,
    },
  };
});

/* ============================== payments.c ============================== */

type PCCopy = {
  appLabel: string; status: string[]; steps: Step[]; text1: string; sent: string; approval: Approval; answer: string; doneLabel: string;
  receipt: { title: string; sub: string; venue: string; when: string; lines: Pair[]; total: Pair; each: Pair }; chat: ChatCopy; mem: MemCopy;
  requests: { title: string; sub: string; labels: string[]; rows: Pair[]; foot: string; back: string }; sheet: SheetCopy; behind: Behind;
};

export const paymentsC2 = localized((tr): ScenarioScene => {
  const c = tr.raw<PCCopy>("demos.r6.payments.c");
  const pay = tr.sub("demos.surfaces.pay");
  const prompt = scenarioMeta("payments.c", tr).prompt;
  const S = sendAt(prompt);
  const P = payTimes(S + 10800);
  const T = { rec: S + 500, chat: S + 3500, mem: S + 6000, text1: S + 7600, limit: S + 7800, rec2: S + 9200, req: P.receipt + 600, paid: P.receipt + 3000, tell: P.receipt + 4800, reply: P.receipt + 6600, done: P.receipt + 8000 };
  const steps = {
    rec: step(c.steps[0] as Step, T.rec, T.chat - 300), chat: step(c.steps[1] as Step, T.chat, T.mem - 300), mem: step(c.steps[2] as Step, T.mem, T.text1 - 200),
    limit: step(c.steps[3] as Step, T.limit, T.rec2 + 300), ask: step(c.steps[4] as Step, T.req, T.tell - 200), tell: step(c.steps[5] as Step, T.tell, T.tell + 1500),
  };
  const thread: ThreadMsg[] = [
    ...ThreadBubbles(c.chat, T.chat + 100, 700, [0, 1, 2]),
    { who: "You", hue: hue("You"), time: "", text: c.chat.tuti, at: T.tell + 200, me: true, by: c.chat.by },
  ];
  const spec = sheetSpec(c.sheet, pay, { before: 0, amount: 240, max: 300, over: false });
  const [lReq, lPaid] = c.requests.labels;
  const panels: Panel[] = [
    { key: "rec", at: T.rec, app: "files", title: c.receipt.title, sub: c.receipt.sub, node: (t) => <ReceiptPanel t={t} c={c.receipt} at={T.rec + 300} /> },
    { key: "chat", at: T.chat, app: "whatsapp", title: c.chat.title, sub: c.chat.sub, node: (t) => <ThreadPanel t={t} msgs={thread} /> },
    { key: "mem", at: T.mem, app: "memory", title: c.mem.title, sub: c.mem.sub, node: (t) => <MemPanel t={t} {...mem(c.mem, T.mem)} used={c.mem.used} foot={c.mem.foot} /> },
    { key: "rec2", at: T.rec2, app: "files", title: c.receipt.title, sub: c.receipt.sub, node: (t) => <ReceiptPanel t={t} c={c.receipt} at={0} each eachAt={T.rec2 + 300} /> },
    { key: "req", at: T.req, app: "card", title: c.requests.title, sub: c.requests.sub, node: (t) => (
      <ListPanel t={t} rows={c.requests.rows.map(([n, amt], i) => {
        const paid = i === 0 && t >= T.paid;
        return { key: n, at: T.req + 200 + i * 350, lead: <Person name={n} hue={hue(n)} size={30} />, title: n, right: <span className="flex items-center gap-2"><b className="text-[14px] tabular-nums">{amt}</b><Chip tone={paid ? "success" : "plain"}>{paid && <Ico name="check" size={10} stroke={2.8} />}{paid ? lPaid : lReq}</Chip></span> };
      })}
        foot={<p className={cx("flex items-center justify-between rounded-[14px] bg-(--d-mist) px-3 py-2 text-[12.5px] dm-t", t >= T.req + 1400 ? "opacity-100" : "opacity-0")}><span className="text-(--d-muted)">{c.requests.foot}</span><span className="font-medium text-(--d-success-text)">{c.requests.back}</span></p>} />
    ) },
    { key: "tell", at: T.tell, app: "whatsapp", title: c.chat.title, sub: c.chat.sub, node: (t) => <ThreadPanel t={t} msgs={thread} /> },
  ];
  return {
    app: "card", appLabel: c.appLabel, duration: T.done + HOLD,
    Surface: ({ t }) => stage(t, panels, P, spec, c.behind),
    chat: {
      prompt,
      status: [[T.rec, c.status[0]], [T.chat, c.status[1]], [T.mem, c.status[2]], [T.limit, c.status[3]], [P.sheet, c.status[4]], [P.scan, c.status[5]], [P.signed, c.status[6]], [T.req, c.status[7]], [T.tell, c.status[8]]],
      steps: [],
      blocks: [
        { at: T.rec, node: pills([steps.rec, steps.chat, steps.mem, steps.limit]) },
        { at: T.text1, text: c.text1 },
        { at: P.sheet + 400, text: c.sent },
        { at: P.sheet + 1000, only: "phone", node: (t) => <ApprovalCard t={t} at={P.sheet + 1000} approveAt={P.press} kind="Payment" title={c.approval.title} rows={c.approval.rows} allowLabel={c.approval.allow} doneLabel={c.approval.done} /> },
        { at: T.req, node: pills([steps.ask, steps.tell]) },
        { at: T.reply, text: c.answer },
      ],
      doneAt: T.done, doneLabel: c.doneLabel,
    },
  };
});

/* ============================== shopping.a ============================== */

type SACopy = {
  appLabel: string; status: string[]; steps: Step[]; text1: string; sent: string; approval: Approval; answer: string; doneLabel: string; chat: ChatCopy;
  guests: { title: string; sub: string; used: string; rows: Pair[] }; menu: { title: string; sub: string; rows: Array<[string, string, string]> };
  cart: { title: string; sub: string; rows: Array<[string, string, string]>; total: Pair };
  cal: { title: string; sub: string; free: string; days: Array<[string, string, string[], string]>; dinner: string }; sheet: SheetCopy; behind: Behind;
};

export const shoppingA2 = localized((tr): ScenarioScene => {
  const c = tr.raw<SACopy>("demos.r6.shopping.a");
  const pay = tr.sub("demos.surfaces.pay");
  const prompt = scenarioMeta("shopping.a", tr).prompt;
  const S = sendAt(prompt);
  const P = payTimes(S + 12400);
  const T = { chat: S + 500, guests: S + 3100, menu: S + 5200, cart: S + 7200, cal: S + 9400, text1: S + 11000, calAdd: P.receipt + 600, tell: P.receipt + 2400, reply: P.receipt + 4400, done: P.receipt + 5800 };
  const steps = {
    rsvp: step(c.steps[0] as Step, T.chat, T.guests - 300), diets: step(c.steps[1] as Step, T.guests, T.menu - 300), menu: step(c.steps[2] as Step, T.menu, T.cart - 300), cart: step(c.steps[3] as Step, T.cart, T.cal - 300),
    slot: step(c.steps[4] as Step, T.cal, T.text1 - 100), add: step(c.steps[5] as Step, T.calAdd, T.tell - 200), tell: step(c.steps[6] as Step, T.tell, T.tell + 1500),
  };
  const thread: ThreadMsg[] = [
    ...ThreadBubbles(c.chat, T.chat + 100, 500, [0, 1, 2, 3]),
    { who: "You", hue: hue("You"), time: "", text: c.chat.tuti, at: T.tell + 200, me: true, by: c.chat.by },
  ];
  const days: CalDay[] = c.cal.days.map(([d, n, ev, add], i) => ({
    d, n, ev: [...ev.map((text) => ({ text })), ...(add ? [{ text: add, at: i === 1 ? T.cal + 1500 : T.calAdd + 300, tone: "new" as const }] : [])],
    freeAt: i === 1 ? T.cal + 600 : undefined, freeUntil: T.cal + 1500,
  }));
  const spec = sheetSpec(c.sheet, pay, { before: 120, amount: 96, max: 500, app: "store" });
  const panels: Panel[] = [
    { key: "chat", at: T.chat, app: "whatsapp", title: c.chat.title, sub: c.chat.sub, node: (t) => <ThreadPanel t={t} msgs={thread} /> },
    { key: "guests", at: T.guests, app: "memory", title: c.guests.title, sub: c.guests.sub, node: (t) => <GuestGrid t={t} c={c.guests} from={T.guests + 300} /> },
    { key: "menu", at: T.menu, app: "food", title: c.menu.title, sub: c.menu.sub, node: (t) => (
      <ListPanel t={t} rows={c.menu.rows.map(([n, dish, tags], i) => ({ key: dish, at: T.menu + 200 + i * 500, lead: <Badge text={n} />, title: dish, sub: tags, right: <Check size={22} /> }))}
        foot={<div className={cx("flex flex-wrap gap-1.5 dm-t", t >= T.menu + 2000 ? "opacity-100" : "opacity-0")}>{c.guests.rows.filter(([, d]) => d !== "Eats anything").map(([n, d]) => <Chip key={n} tone="success"><Ico name="check" size={10} stroke={2.8} />{d}</Chip>)}</div>} />
    ) },
    { key: "cart", at: T.cart, app: "store", title: c.cart.title, sub: c.cart.sub, node: (t) => (
      <ListPanel t={t} rows={c.cart.rows.map(([n, q, p], i) => ({ key: n, at: T.cart + 200 + i * 380, lead: <IconBadge name="cart" />, title: n, sub: q || undefined, right: <b className="text-[13.5px] tabular-nums">{p}</b> }))}
        foot={<p className={cx("flex items-center justify-between rounded-[14px] bg-(--d-mist) px-3 py-2.5 text-[14px] font-semibold dm-t", t >= T.cart + 2200 ? "opacity-100" : "opacity-0")}><span>{c.cart.total[0]}</span><span className="tabular-nums">{c.cart.total[1]}</span></p>} />
    ) },
    { key: "cal", at: T.cal, app: "calendar", title: c.cal.title, sub: c.cal.sub, node: (t) => <CalPanel t={t} days={days} free={c.cal.free} /> },
    { key: "cal2", at: T.calAdd, app: "calendar", title: c.cal.title, sub: c.cal.sub, node: (t) => <CalPanel t={t} days={days.map((d, i) => i === 2 ? { ...d, ev: [...d.ev, { text: c.cal.dinner, at: T.calAdd + 700, tone: "new" as const }] } : d)} free={c.cal.free} /> },
    { key: "tell", at: T.tell, app: "whatsapp", title: c.chat.title, sub: c.chat.sub, node: (t) => <ThreadPanel t={t} msgs={thread} /> },
  ];
  return {
    app: "store", appLabel: c.appLabel, duration: T.done + HOLD,
    Surface: ({ t }) => stage(t, panels, P, spec, c.behind),
    chat: {
      prompt,
      status: [[T.chat, c.status[0]], [T.guests, c.status[1]], [T.menu, c.status[2]], [T.cart, c.status[3]], [T.cal, c.status[4]], [P.sheet, c.status[5]], [P.scan, c.status[6]], [P.signed, c.status[7]], [T.tell, c.status[8]]],
      steps: [],
      blocks: [
        { at: T.chat, node: pills([steps.rsvp, steps.diets, steps.menu, steps.cart, steps.slot]) },
        { at: T.text1, text: c.text1 },
        { at: P.sheet + 400, text: c.sent },
        { at: P.sheet + 1000, only: "phone", node: (t) => <ApprovalCard t={t} at={P.sheet + 1000} approveAt={P.press} kind="Checkout" title={c.approval.title} rows={c.approval.rows} allowLabel={c.approval.allow} doneLabel={c.approval.done} /> },
        { at: T.calAdd, node: pills([steps.add, steps.tell]) },
        { at: T.reply, text: c.answer },
      ],
      doneAt: T.done, doneLabel: c.doneLabel,
    },
  };
});

/* ============================== shopping.b ============================== */

type SBCopy = {
  appLabel: string; status: string[]; steps: Step[]; text1: string; sent: string; approval: Approval; answer: string; doneLabel: string;
  dash: { title: string; sub: string; stats: Array<[string, string, string]>; spark: string; points: number[]; labels: string[] };
  stock: { title: string; sub: string; cols: [string, string, string]; chips: [string, string]; rows: Array<[string, number, number]> }; mem: MemCopy;
  quote: { title: string; sub: string; from: string; subject: string; meta: string; chip: string; rows: Pair[]; total: Pair; ships: string };
  ops: { title: string; sub: string; done: string; doneSub: string; channel: string; msg: string; by: string; time: string }; sheet: SheetCopy; behind: Behind;
};

export const shoppingB2 = localized((tr): ScenarioScene => {
  const c = tr.raw<SBCopy>("demos.r6.shopping.b");
  const pay = tr.sub("demos.surfaces.pay");
  const prompt = scenarioMeta("shopping.b", tr).prompt;
  const S = sendAt(prompt);
  const P = payTimes(S + 10800);
  const T = { dash: S + 500, stock: S + 3500, mem: S + 5600, quote: S + 7400, text1: S + 9400, ops: P.receipt + 600, post: P.receipt + 2200, reply: P.receipt + 3800, done: P.receipt + 5200 };
  const steps = {
    sales: step(c.steps[0] as Step, T.dash, T.stock - 300), stock: step(c.steps[1] as Step, T.stock, T.mem - 300), mem: step(c.steps[2] as Step, T.mem, T.quote - 300), quote: step(c.steps[3] as Step, T.quote, T.text1 - 100),
    order: step(c.steps[4] as Step, T.ops, T.post - 200), post: step(c.steps[5] as Step, T.post, T.post + 1500),
  };
  const spec = sheetSpec(c.sheet, pay, { before: 0, amount: 480, max: 500, app: "store" });
  const [lLow, lOk] = c.stock.chips;
  const panels: Panel[] = [
    { key: "dash", at: T.dash, app: "store", title: c.dash.title, sub: c.dash.sub, node: (t) => (
      <div className="flex h-full min-h-0 flex-col gap-2 overflow-hidden p-2.5 @3xl:gap-3 @3xl:p-4">
        <div className="grid grid-cols-3 gap-1.5 @3xl:gap-3">
          {c.dash.stats.map(([l, v, s], i) => <Stat key={l} t={t} at={T.dash + 200 + i * 300} label={l} value={v} sub={s} tone={i === 0 ? "success" : i === 2 ? "danger" : "plain"} />)}
        </div>
        <Spark t={t} at={T.dash + 1200} points={c.dash.points} labels={c.dash.labels} caption={c.dash.spark} />
      </div>
    ) },
    { key: "stock", at: T.stock, app: "store", title: c.stock.title, sub: c.stock.sub, node: (t) => (
      <StockPanel t={t} cols={c.stock.cols} rows={c.stock.rows.map(([n, on, point], i) => ({ n, on, point, at: T.stock + 200 + i * 280, lowAt: on < point ? T.stock + 1700 + i * 300 : Infinity, chip: on < point ? lLow : lOk }))} />
    ) },
    { key: "mem", at: T.mem, app: "memory", title: c.mem.title, sub: c.mem.sub, node: (t) => <MemPanel t={t} {...mem(c.mem, T.mem)} used={c.mem.used} foot={c.mem.foot} /> },
    { key: "quote", at: T.quote, app: "gmail", title: c.quote.title, sub: c.quote.sub, node: (t) => (
      <div className="flex h-full min-h-0 flex-col gap-2 overflow-hidden p-2.5 @3xl:p-4">
        <MailCard from={c.quote.from} hue={HUES.sand} subject={c.quote.subject} meta={c.quote.meta} chip={t >= T.quote + 2200 ? <Chip tone="success" className="dm-pop">{c.quote.chip}</Chip> : undefined}>
          <LineItems t={t} at={T.quote + 500} rows={c.quote.rows} total={c.quote.total} />
          <p className={cx("text-[12px] text-(--d-muted) dm-t", t >= T.quote + 1900 ? "opacity-100" : "opacity-0")}>{c.quote.ships}</p>
        </MailCard>
      </div>
    ) },
    { key: "ops", at: T.ops, app: "store", title: c.ops.title, sub: c.ops.sub, node: (t) => (
      <div className="flex h-full min-h-0 flex-col gap-3 overflow-hidden p-2.5 @3xl:p-4">
        <Done title={c.ops.done} sub={c.ops.doneSub} />
        <SlackPost t={t} at={T.post} channel={c.ops.channel} who="Vixi" time={c.ops.time} by={c.ops.by} text={c.ops.msg} />
      </div>
    ) },
  ];
  return {
    app: "store", appLabel: c.appLabel, duration: T.done + HOLD,
    Surface: ({ t }) => stage(t, panels, P, spec, c.behind),
    chat: {
      prompt,
      status: [[T.dash, c.status[0]], [T.stock, c.status[1]], [T.mem, c.status[2]], [T.quote, c.status[3]], [P.sheet, c.status[4]], [P.scan, c.status[5]], [P.signed, c.status[6]], [T.post, c.status[7]]],
      steps: [],
      blocks: [
        { at: T.dash, node: pills([steps.sales, steps.stock, steps.mem, steps.quote]) },
        { at: T.text1, text: c.text1 },
        { at: P.sheet + 400, text: c.sent },
        { at: P.sheet + 1000, only: "phone", node: (t) => <ApprovalCard t={t} at={P.sheet + 1000} approveAt={P.press} kind="Checkout" title={c.approval.title} rows={c.approval.rows} allowLabel={c.approval.allow} doneLabel={c.approval.done} /> },
        { at: T.ops, node: pills([steps.order, steps.post]) },
        { at: T.reply, text: c.answer },
      ],
      doneAt: T.done, doneLabel: c.doneLabel,
    },
  };
});

/* ============================== shopping.c ============================== */

type SCCopy = {
  appLabel: string; status: string[]; steps: Step[]; text1: string; answer: string; doneLabel: string;
  approval: Approval & { snippet: string }; customers: { title: string; sub: string; selected: string; rows: Array<[string, string, string]> }; mem: MemCopy;
  draft: DraftCopy & { title: string; sub: string };
  schedule: { title: string; sub: string; caption: string; bars: Array<[string, number]>; when: string; who: string; draft: string; scheduled: string };
  done: { title: string; sub: string; doneTitle: string; doneSub: string; reminder: string; reminderSub: string };
};

export const shoppingC2 = localized((tr): ScenarioScene => {
  const c = tr.raw<SCCopy>("demos.r6.shopping.c");
  const prompt = scenarioMeta("shopping.c", tr).prompt;
  const S = sendAt(prompt);
  const T = { cust: S + 500, pick: S + 3300, mem: S + 4800, draft: S + 6600, prev: S + 9600, sched: S + 10800, pickBar: S + 12000, text1: S + 4600, ask: S + 13400, ok: S + 17600, done1: S + 17900, rem: S + 19000, reply: S + 20800, fin: S + 22200 };
  const steps = {
    read: step(c.steps[0] as Step, T.cust, T.pick - 400), group: step(c.steps[1] as Step, T.pick - 400, T.mem - 300), mem: step(c.steps[2] as Step, T.mem, T.draft - 300), draft: step(c.steps[3] as Step, T.draft, T.sched - 300),
    time: step(c.steps[4] as Step, T.sched, T.ask - 300), sched: step(c.steps[5] as Step, T.ok, T.rem - 200), rem: step(c.steps[6] as Step, T.rem, T.rem + 1500),
  };
  const d = c.draft;
  const panels: Panel[] = [
    { key: "cust", at: T.cust, app: "store", title: c.customers.title, sub: c.customers.sub, node: (t) => (
      <ListPanel t={t} rows={c.customers.rows.map(([n, s, k], i) => ({
        key: n, at: T.cust + 200 + i * 350, lead: <IconBadge name="user" />, title: n, sub: s, right: <b className="text-[14px] tabular-nums">{k}</b>,
        pickAt: i < 3 ? T.pick + i * 250 : undefined, dimAt: i === 3 ? T.pick : undefined,
      }))} foot={<p className={cx("flex items-center justify-between rounded-[14px] bg-(--d-iris-soft) px-3 py-2 text-[13px] font-semibold text-(--d-iris-text) dm-t", t >= T.pick + 800 ? "opacity-100" : "opacity-0")}><span>{c.customers.selected}</span><Ico name="check" size={14} stroke={2.6} /></p>} />
    ) },
    { key: "mem", at: T.mem, app: "memory", title: c.mem.title, sub: c.mem.sub, node: (t) => <MemPanel t={t} {...mem(c.mem, T.mem)} used={c.mem.used} foot={c.mem.foot} /> },
    { key: "draft", at: T.draft, app: "gmail", title: d.title, sub: d.sub, node: (t) => <EmailPanel t={t} d={d} at={T.draft + 300} previewAt={T.prev} /> },
    { key: "sched", at: T.sched, app: "calendar", title: c.schedule.title, sub: c.schedule.sub, node: (t) => <ScheduleBars t={t} c={c.schedule} at={T.sched + 300} pickAt={T.pickBar} schedAt={T.ok} /> },
    { key: "done", at: T.done1, app: "gmail", title: c.done.title, sub: c.done.sub, node: (t) => (
      <div className="flex h-full min-h-0 flex-col gap-3 overflow-hidden p-2.5 @3xl:p-4">
        <Done title={c.done.doneTitle} sub={c.done.doneSub} />
        {t >= T.rem && (
          <div className="dm-rise flex items-center gap-2.5 rounded-[14px] border border-(--d-line) px-3 py-2.5">
            <IconBadge name="calendar" />
            <div className="min-w-0 flex-1 leading-tight"><p className="truncate text-[13px] font-semibold">{c.done.reminder}</p><p className="truncate text-[11.5px] text-(--d-muted)">{c.done.reminderSub}</p></div>
            <Chip tone="iris">+1</Chip>
          </div>
        )}
      </div>
    ) },
  ];
  return {
    app: "store", appLabel: c.appLabel, duration: T.fin + HOLD,
    Surface: ({ t }) => <MoneyStage t={t} panels={panels} />,
    chat: {
      prompt,
      status: [[T.cust, c.status[0]], [T.pick - 400, c.status[1]], [T.mem, c.status[2]], [T.draft, c.status[3]], [T.sched, c.status[4]], [T.ask, c.status[5]], [T.ok, c.status[6]], [T.rem, c.status[7]]],
      steps: [],
      blocks: [
        { at: T.cust, node: pills([steps.read, steps.group, steps.mem, steps.draft, steps.time]) },
        { at: T.ask - 200, text: c.text1 },
        { at: T.ask, node: (t) => (
          <ApprovalCard t={t} at={T.ask} approveAt={T.ok} kind="Send" title={c.approval.title} rows={c.approval.rows} allowLabel={c.approval.allow} doneLabel={c.approval.done}>
            <p className="mt-2 rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] leading-[18px]">{renderMerge(c.approval.snippet, false, d)}</p>
          </ApprovalCard>
        ) },
        { at: T.ok, node: pills([steps.sched, steps.rem]) },
        { at: T.reply, text: c.answer },
      ],
      doneAt: T.fin, doneLabel: c.doneLabel,
    },
  };
});
