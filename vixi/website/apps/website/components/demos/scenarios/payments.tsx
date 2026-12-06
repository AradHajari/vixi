import { localized } from "../i18n";
import { AppTile } from "../icons";
import { ApprovalCard, sendAt } from "../kit";
import { HOLD } from "../scenes/types";
import { scenarioMeta } from "./meta";
import { RAction, RCard } from "./reel-kit";
import { PaySurface, type PaySpec, type PayTiming } from "./surfaces";
import type { ScenarioScene } from "./types";
import type { Translator } from "@vixi/ui/lib/i18n/format";

function Behind({ title, rows, due }: { title: string; rows: Array<[string, string]>; due: [string, string] }) {
  return (
    <div className="absolute inset-0 flex flex-col gap-2 p-3">
      <p className="text-[15px] font-semibold tracking-[-0.01em]">{title}</p>
      <div className="rounded-2xl border border-(--d-line) bg-(--d-cloud) p-3">
        {rows.map(([a, b]) => <p key={a} className="flex justify-between py-0.5 text-[12px]"><span className="text-(--d-muted)">{a}</span><span className="font-medium">{b}</span></p>)}
        <p className="mt-2 flex items-center justify-between rounded-xl bg-(--d-mist) px-2.5 py-1.5 text-[11.5px]"><span className="text-(--d-muted)">{due[0]}</span><span className="font-medium tabular-nums text-(--d-warn-text)">{due[1]}</span></p>
      </div>
    </div>
  );
}

type Pairs = Array<[string, string]>;
const pairs = (s: Translator, key: string) => s.raw<Pairs>(key);

/* ---------- payments.b: a deposit within your weekly limit ---------- */

export const paymentsB = localized((tr): ScenarioScene => {
  const ns = "demos.scenarios.payments.b";
  const s = tr.sub(ns);
  const pB = scenarioMeta("payments.b", tr).prompt;
  const SB = sendAt(pB);
  const B = { invoice: SB + 700, limits: SB + 1500, sheet: SB + 2300, press: SB + 4600, scan: SB + 4900, signed: SB + 6300, receipt: SB + 7400, reply: SB + 7700, done: SB + 9100 };
  const SPEC_B: PaySpec = {
    app: "card", question: s("spec.question"), sub: s("spec.sub"),
    limit: { label: s("spec.limitLabel"), before: 40, amount: 180, max: 500, note: s("spec.limitNote") },
    receipt: { label: s("spec.receiptLabel"), amount: s("spec.amount"), rows: pairs(tr, `${ns}.spec.receiptRows`), foot: s("spec.foot") },
  };
  return {
    app: "card",
    appLabel: s("appLabel"),
    duration: B.done + HOLD,
    Surface: ({ t }) => (
      <PaySurface t={t} T={B as PayTiming} spec={SPEC_B}
        behind={<Behind title={s("behind.title")} rows={pairs(tr, `${ns}.behind.rows`)} due={[s("behind.dueLabel"), s("behind.due")]} />}
        bullets={[["card", s("bullets.0")], ["shield", s("bullets.1")], ["lock", s("bullets.2")]]} />
    ),
    chat: {
      prompt: pB,
      status: [[B.invoice, s("status.invoice")], [B.limits, s("status.limits")], [B.sheet, s("status.sheet")], [B.scan, s("status.scan")], [B.signed, s("status.pay")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: B.invoice, done: B.limits },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: B.limits, done: B.sheet },
        { running: s("steps.2.running"), label: s("steps.2.label"), at: B.sheet, done: B.signed },
      ],
      blocks: [
        { at: B.sheet + 300, text: s("sent") },
        { at: B.sheet + 900, only: "phone", node: (t) => (
          <ApprovalCard t={t} at={B.sheet + 900} approveAt={B.press} kind="Payment" title={s("approval.title")}
            rows={pairs(tr, `${ns}.approval.rows`)} allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ) },
        { at: B.reply, text: s("answer") },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "card", request: s("reel.request"),
      steps: [s("reel.steps.0"), s("reel.steps.1")],
      result: (dt) => (
        <RCard app="card" kicker={s("reel.kicker")} title={s("reel.title")}>
          <RAction dt={dt} label={s("reel.action")} done={s("reel.actionDone")} pending={{ label: s("reel.pending"), ms: 700 }} />
        </RCard>
      ),
      read: 700,
    },
  };
});

/* ---------- payments.c: over the limit, so Vixi asks first ---------- */

export const paymentsC = localized((tr): ScenarioScene => {
  const ns = "demos.scenarios.payments.c";
  const s = tr.sub(ns);
  const pC = scenarioMeta("payments.c", tr).prompt;
  const SC = sendAt(pC);
  const C = { find: SC + 700, limits: SC + 1600, sheet: SC + 2600, press: SC + 5200, scan: SC + 5500, signed: SC + 6900, receipt: SC + 8000, reply: SC + 8300, done: SC + 9800 };
  const SPEC_C: PaySpec = {
    app: "card", question: s("spec.question"), sub: s("spec.sub"),
    limit: { label: s("spec.limitLabel"), before: 0, amount: 240, max: 300, over: false, note: s("spec.limitNote") },
    confirm: s("spec.confirm"),
    receipt: { label: s("spec.receiptLabel"), amount: s("spec.amount"), rows: pairs(tr, `${ns}.spec.receiptRows`), foot: s("spec.foot") },
  };
  return {
    app: "card",
    appLabel: s("appLabel"),
    duration: C.done + HOLD,
    Surface: ({ t }) => (
      <PaySurface t={t} T={C as PayTiming} spec={SPEC_C}
        behind={<Behind title={s("behind.title")} rows={pairs(tr, `${ns}.behind.rows`)} due={[s("behind.dueLabel"), s("behind.due")]} />}
        bullets={[["shield", s("bullets.0")], ["card", s("bullets.1")], ["lock", s("bullets.2")]]} />
    ),
    chat: {
      prompt: pC,
      status: [[C.find, s("status.find")], [C.limits, s("status.limits")], [C.sheet, s("status.sheet")], [C.scan, s("status.scan")], [C.signed, s("status.pay")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: C.find, done: C.limits },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: C.limits, done: C.sheet },
        { running: s("steps.2.running"), label: s("steps.2.label"), at: C.sheet, done: C.signed },
      ],
      blocks: [
        { at: C.sheet + 300, text: s("sent") },
        { at: C.sheet + 900, only: "phone", node: (t) => (
          <ApprovalCard t={t} at={C.sheet + 900} approveAt={C.press} kind="Payment" title={s("approval.title")}
            rows={pairs(tr, `${ns}.approval.rows`)} allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ) },
        { at: C.receipt, only: "phone", node: () => (
          <div className="flex items-center gap-2.5 rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-2.5">
            <AppTile app="card" size={30} />
            <div className="min-w-0 flex-1 leading-tight"><p className="truncate text-[13px] font-semibold">{s("receipt.title")}</p><p className="truncate text-[11.5px] text-(--d-muted)">{s("receipt.sub")}</p></div>
          </div>
        ) },
        { at: C.reply, text: s("answer") },
      ],
      doneAt: C.done,
      doneLabel: s("doneLabel"),
    },
  };
});
