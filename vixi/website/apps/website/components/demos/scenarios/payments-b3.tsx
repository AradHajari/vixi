/**
 * payments.b, rebuilt as a clear two-turn chat:
 *   turn 1  "Which subscriptions am I not using?"  -> Netflix and gym unused -> approve "Cancel both"
 *   turn 2  "Now pay my other bills."              -> 3 bills in Gmail, limit, memory -> Face ID -> paid
 * Surface: the subscriptions list (Unused chips, then struck-through Cancelled) crossfades to the bills list (Paid ticks).
 * Copy: demos.scenarios.payments.b3.*. The earlier films (paymentsB, paymentsB2) stay unused.
 */
import type { ReactNode } from "react";
import { localized } from "../i18n";
import { Ico } from "../icons";
import { ApprovalCard, Chip, DoneLine, StepPill, cx, sendAt, type ChatStep } from "../kit";
import { HOLD } from "../scenes/types";
import { ease } from "../timeline";
import { scenarioMeta } from "./meta";
import { RAction, RCard, RRows } from "./reel-kit";
import { ApprovalSheet, Badge, IconBadge, ListPanel, MoneyStage, SheetBehind, type Panel, type SheetSpec } from "./money-ui";
import type { ScenarioScene } from "./types";

type Pair = [string, string];
type Step = [string, string];
type Copy = {
  appLabel: string; status: string[]; pills1: Step[]; text1: string; user2: string; pills2: Step[]; text2: string; paid: string; answer: string; doneLabel: string;
  cancel: { title: string; rows: Pair[]; allow: string; done: string };
  pay: { title: string; rows: Pair[]; allow: string; done: string };
  subs: { title: string; sub: string; unused: string; inUse: string; cancelled: string; save: string; rows: Array<[string, string, string]> };
  bills: { title: string; sub: string; paid: string; due: string; limit: string; limitNote: string; rows: Pair[] };
  sheet: { question: string; sub: string; confirm: string; limitLabel: string; limitNote: string; receiptLabel: string; amount: string; receiptRows: Pair[]; foot: string };
  behind: { title: string; rows: Pair[]; dueLabel: string; due: string };
  reel: { label: string; request: string; steps: [string, string]; kicker: string; title: string; rows: Pair[]; action: string; actionDone: string; pending: string };
};

const step = (s: Step, at: number, done: number): ChatStep => ({ running: s[0], label: s[1], at, done });
const pills = (steps: ChatStep[]) => Object.assign((t: number): ReactNode => (
  <ul className="flex flex-col items-start gap-0.5">{steps.filter((s) => t >= s.at).map((s) => <StepPill key={s.label} s={s} t={t} />)}</ul>
), { __steps: steps });

export const paymentsB3 = localized((tr): ScenarioScene => {
  const c = tr.raw<Copy>("demos.scenarios.payments.b3");
  const pay = tr.sub("demos.surfaces.pay");
  const prompt = scenarioMeta("payments.b", tr).prompt;
  const S = sendAt(prompt);

  // Turn 1: check, ask, cancel.
  const A = { p0: S + 400, p1: S + 2000, p2: S + 3600, text1: S + 5400, ask: S + 7400, ok: S + 10800 };
  // Turn 2: your message, the bills, the phone.
  const U = A.ok + 2800;
  const B = { type: U - 1100, user: U, p0: U + 1700, p1: U + 3300, p2: U + 4900, text2: U + 6700, sheet: U + 8400 };
  const P = { sheet: B.sheet, press: B.sheet + 4400, scan: B.sheet + 4700, signed: B.sheet + 6100, receipt: B.sheet + 7200, until: B.sheet + 8800 };
  const E = { paid: P.receipt + 600, answer: P.receipt + 2300, done: P.receipt + 4000 };

  const s1 = [step(c.pills1[0], A.p0, A.p1 - 200), step(c.pills1[1], A.p1, A.p2 - 200), step(c.pills1[2], A.p2, A.text1 - 300)];
  const s2 = [step(c.pills2[0], B.p0, B.p1 - 200), step(c.pills2[1], B.p1, B.p2 - 200), step(c.pills2[2], B.p2, B.text2 - 300)];

  /* ---- right pane ---- */
  const SubsList = ({ t }: { t: number }) => {
    const kept: number[] = [];
    return (
      <ListPanel t={t} rows={c.subs.rows.map(([n, price, note], i) => {
        const unusedAt = i === 0 ? A.p1 + 1200 : i === 1 ? A.p2 + 1200 : undefined;
        const canceled = unusedAt !== undefined && t >= A.ok + 300 + i * 500;
        const gone = canceled && !kept.includes(i);
        const flagged = unusedAt !== undefined && t >= unusedAt;
        const chip = gone ? <Chip tone="success"><Ico name="check" size={10} stroke={2.8} />{c.subs.cancelled}</Chip> : flagged && !canceled ? <Chip tone="warn">{c.subs.unused}</Chip> : <Chip>{c.subs.inUse}</Chip>;
        return {
          key: n, at: A.p0 + i * 260, lead: <Badge text={gone ? "✓" : n.slice(0, 1)} />,
          title: <span className={cx(gone && "text-(--d-muted) line-through")}>{n}</span>,
          sub: <span className={cx(gone && "line-through")}>{note}</span>,
          right: (
            <span className="flex shrink-0 items-center gap-2">
              <span className={cx("text-[12.5px] tabular-nums text-(--d-muted)", gone && "line-through")}>{price}</span>
              {chip}
            </span>
          ),
        };
      })}
      foot={<p className={cx("flex items-center justify-center rounded-[14px] bg-(--d-success-soft) px-3 py-1.5 text-[12.5px] font-medium text-(--d-success-text) dm-t", t >= A.ok + 1500 && kept.length < 2 ? "opacity-100" : "opacity-0")}>{c.subs.save}</p>} />
    );
  };
  const subsNode = (t: number) => <SubsList t={t} />;
  const billsNode = (t: number) => {
    const used = 180 * ease(t, P.signed, P.signed + 1000);
    return (
      <ListPanel t={t} rows={c.bills.rows.map(([n, amt], i) => {
        const paidAt = P.signed + 200 + i * 400;
        return {
          key: n, at: B.p0 + 200 + i * 300, lead: <IconBadge name="receipt" />, title: n, sub: c.bills.due,
          right: (
            <span className="flex shrink-0 items-center gap-2">
              <b className="text-[13.5px] tabular-nums">{amt}</b>
              {t >= paidAt ? <Chip tone="success"><Ico name="check" size={10} stroke={2.8} />{c.bills.paid}</Chip> : null}
            </span>
          ),
        };
      })}
      foot={(
        <div className={cx("rounded-[14px] bg-(--d-mist) px-3 py-2 text-[12px] dm-t", t >= B.p1 + 1200 ? "opacity-100" : "opacity-0")}>
          <p className="flex items-center justify-between"><span className="text-(--d-muted)">{c.bills.limit}</span><span className="font-medium tabular-nums">{pay("used", { used: Math.round(used), max: 500 })}</span></p>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-(--d-line)"><div className="h-full rounded-full bg-(--d-ink)" style={{ width: `${(used / 500) * 100}%` }} /></div>
          <p className="mt-1 text-[11px] text-(--d-success-text)">{c.bills.limitNote}</p>
        </div>
      )} />
    );
  };
  const panels: Panel[] = [
    { key: "subs", at: 0, app: "card", title: c.subs.title, sub: c.subs.sub, node: subsNode },
    { key: "bills", at: B.p0 - 100, app: "card", title: c.bills.title, sub: c.bills.sub, node: billsNode },
  ];
  const spec: SheetSpec = {
    app: "card", question: c.sheet.question, sub: c.sheet.sub, lines: c.bills.rows, card: "Visa •• 4242", confirm: c.sheet.confirm, cardLabel: pay("card"), notNow: pay("notNow"),
    faceLabel: pay("faceId"), signedLabel: pay("signed"), approveLabel: c.sheet.confirm,
    limit: { label: c.sheet.limitLabel, before: 0, amount: 180, max: 500, note: c.sheet.limitNote, usedFmt: (used, max) => pay("used", { used, max }) },
    receipt: { label: c.sheet.receiptLabel, amount: c.sheet.amount, rows: c.sheet.receiptRows, foot: c.sheet.foot },
  };

  /* ---- the second message: typing dots, then a bubble that looks like the first ---- */
  const user2 = (t: number): ReactNode => (
    <div className="flex justify-end">
      {t < B.user ? (
        <span className="inline-flex items-center gap-1 rounded-[20px] rounded-ee-[6px] bg-(--d-ink) px-3.5 py-3.5 text-(--d-on-ink)" aria-hidden>
          {[0, 1, 2].map((i) => <span key={i} className="size-1.5 rounded-full bg-current" style={{ opacity: 0.35 + 0.65 * Math.abs(Math.sin((t - B.type) / 260 - i * 0.7)) }} />)}
        </span>
      ) : (
        <p className="max-w-[86%] rounded-[20px] rounded-ee-[6px] bg-(--d-ink) px-3.5 py-2 text-[14px] leading-[20px] text-(--d-on-ink)">{c.user2}</p>
      )}
    </div>
  );

  return {
    app: "card",
    appLabel: c.appLabel,
    duration: E.done + HOLD,
    Surface: ({ t }) => (
      <MoneyStage t={t} panels={panels}
        phone={{ at: P.sheet, until: P.until, behind: <SheetBehind title={c.behind.title} rows={c.behind.rows} due={[c.behind.dueLabel, c.behind.due]} />, node: (tt, compact) => <ApprovalSheet t={tt} T={P} spec={spec} compact={compact} /> }} />
    ),
    chat: {
      prompt,
      status: [[A.p0, c.status[0]], [A.ask, c.status[1]], [B.p0, c.status[2]], [P.sheet, c.status[3]], [P.scan, c.status[4]], [P.signed, c.status[5]]],
      steps: [],
      blocks: [
        { at: A.p0, node: pills(s1) },
        { at: A.text1, text: c.text1 },
        { at: A.ask, node: (t) => <ApprovalCard t={t} at={A.ask} approveAt={A.ok} kind="Cancel" title={c.cancel.title} rows={c.cancel.rows} allowLabel={c.cancel.allow} doneLabel={c.cancel.done} /> },
        { at: B.type, node: user2 },
        { at: B.p0, node: pills(s2) },
        { at: B.text2, text: c.text2 },
        { at: P.sheet + 900, only: "phone", node: (t) => <ApprovalCard t={t} at={P.sheet + 900} approveAt={P.press} kind="Payment" title={c.pay.title} rows={c.pay.rows} allowLabel={c.pay.allow} doneLabel={c.pay.done} /> },
        { at: E.paid, node: () => <DoneLine>{c.paid}</DoneLine> },
        { at: E.answer, text: c.answer },
      ],
      doneAt: E.done,
      doneLabel: c.doneLabel,
    },
    reel: {
      label: c.reel.label, app: "card", request: c.reel.request, steps: c.reel.steps,
      result: (dt) => (
        <RCard app="card" kicker={c.reel.kicker} title={c.reel.title}>
          <RRows rows={c.reel.rows} />
          <RAction dt={dt} label={c.reel.action} done={c.reel.actionDone} pending={{ label: c.reel.pending, ms: 700 }} />
        </RCard>
      ),
      read: 900,
    },
  };
});
