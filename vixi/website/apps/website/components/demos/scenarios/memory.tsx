import type { ReactNode } from "react";
import { localized } from "../i18n";
import { AppTile, Ico } from "../icons";
import { ApprovalCard, cx, sendAt } from "../kit";
import { HOLD } from "../scenes/types";
import { scenarioMeta } from "./meta";
import { RAction, RCard, RRows } from "./reel-kit";
import { MemoryList } from "./surfaces";
import type { ScenarioScene } from "./types";

function Notes({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <div className="relative flex min-h-0 flex-col overflow-hidden dm-surface bg-(--d-paper)">
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
        <AppTile app="files" size={22} />
        <div className="min-w-0 flex-1 leading-tight"><p className="truncate text-[13px] font-semibold">{title}</p><p className="truncate text-[11px] text-(--d-muted)">{sub}</p></div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden px-3.5 py-3 text-[12.5px] leading-[18px] @3xl:text-[13px] @3xl:leading-[19px]">{children}</div>
    </div>
  );
}
const Line = ({ lit, children, land }: { lit?: boolean; land?: boolean; children: ReactNode }) => (
  <p className={cx("rounded-lg px-1.5 py-0.5 dm-t", lit && "bg-(--d-iris-soft)", land && "dm-land")}>{children}</p>
);

/* ---------- memory.b: recall what you know about someone ---------- */

export const memoryB = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.memory.b");
  const pB = scenarioMeta("memory.b", tr).prompt;
  const SB = sendAt(pB);
  const B = { recall: SB + 700, notes: SB + 2900, approve: SB + 4000, allow: SB + 6000, reply: SB + 6300, done: SB + 7800 };
  const litB = (i: number) => B.recall + 300 + i * 500;
  return {
    app: "memory",
    appLabel: s("appLabel"),
    duration: B.done + HOLD,
    Surface: ({ t }) => (
      <div className="dm-split grid h-full grid-rows-[minmax(0,1.1fr)_minmax(0,0.9fr)] gap-3 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] @3xl:grid-rows-1">
        <MemoryList t={t} title={s("list.title")} items={[
          { icon: "user", k: s("list.items.0.k"), v: s("list.items.0.v"), litAt: litB(0) },
          { icon: "heart", k: s("list.items.1.k"), v: s("list.items.1.v"), litAt: litB(1) },
          { icon: "food", k: s("list.items.2.k"), v: s("list.items.2.v"), litAt: litB(2) },
          { icon: "calendar", k: s("list.items.3.k"), v: s("list.items.3.v"), litAt: litB(3) },
        ]} />
        <Notes title={s("notes.title")} sub={s("notes.sub")}>
          <Line lit={t >= B.notes && t < B.allow + 1500}>{s("notes.lines.0")}</Line>
          <Line lit={t >= B.notes + 300 && t < B.allow + 1500}>{s("notes.lines.1")}</Line>
          <Line>{s("notes.lines.2")}</Line>
          <Line>{s("notes.lines.3")}</Line>
        </Notes>
      </div>
    ),
    chat: {
      prompt: pB,
      status: [[B.recall, s("status.recall")], [B.notes, s("status.notes")], [B.approve, s("status.answer")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: B.recall, done: B.notes },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: B.notes, done: B.approve },
      ],
      blocks: [
        // The gift is paid for with your OK; the card reuses chips.draft (title) and chips.all (button).
        { at: B.approve, node: (t) => (
          <ApprovalCard t={t} at={B.approve} approveAt={B.allow} kind="Checkout" title={s("chips.draft")}
            rows={[[tr("demos.scenes.memory.approval.payWith"), "Visa •••• 4242"], [tr("demos.scenes.memory.total"), "$42"]]}
            allowLabel={s("chips.all")} doneLabel={s("doneLabel")} />
        ) },
        { at: B.reply, text: s("answer"), wps: 20 },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "memory", request: s("reel.request"),
      steps: [s("reel.steps.0"), s("reel.steps.1")],
      result: (dt) => (
        <RCard app="memory" kicker={s("reel.kicker")} title={s("reel.title")}>
          <RRows rows={[[s("reel.rows.0.0"), s("reel.rows.0.1")], [s("reel.rows.1.0"), s("reel.rows.1.1")]]} />
          <RAction dt={dt} label={s("chips.all")} done={s("doneLabel")} />
        </RCard>
      ),
      read: 500,
    },
  };
});

/* ---------- memory.c: save a fact and use it ---------- */

export const memoryC = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.memory.c");
  const pC = scenarioMeta("memory.c", tr).prompt;
  const SC = sendAt(pC);
  const C = { save: SC + 700, saved: SC + 1500, trip: SC + 2300, added: SC + 3000, es: SC + 3600, esAdded: SC + 4300, approve: SC + 4400, allow: SC + 6400, reply: SC + 6700, done: SC + 8200 };
  return {
    app: "memory",
    appLabel: s("appLabel"),
    duration: C.done + HOLD,
    Surface: ({ t }) => (
      <div className="dm-split grid h-full grid-rows-[minmax(0,1fr)_minmax(0,1fr)] gap-3 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] @3xl:grid-rows-1">
        <MemoryList t={t} items={[
          { icon: "shield", k: s("list.0.k"), v: s("list.0.v"), newAt: C.saved },
          { icon: "seat", k: s("list.1.k"), v: s("list.1.v") },
          { icon: "food", k: s("list.2.k"), v: s("list.2.v") },
          { icon: "user", k: s("list.3.k"), v: s("list.3.v") },
        ]} />
        <Notes title={s("notes.title")} sub={s("notes.sub")}>
          <Line>{s("notes.lines.0")}</Line>
          <Line>{s("notes.lines.1")}</Line>
          {t >= C.added && <Line land lit={t < C.es + 900}><Ico name="shield" size={12} className="me-1 inline align-[-2px] text-(--d-iris)" />{s("notes.allergy")}</Line>}
        </Notes>
      </div>
    ),
    chat: {
      prompt: pC,
      status: [[C.save, s("status.save")], [C.trip, s("status.trip")], [C.es, s("status.es")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: C.save, done: C.saved },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: C.trip, done: C.added },
        { running: s("steps.2.running"), label: s("steps.2.label"), at: C.es, done: C.esAdded },
      ],
      blocks: [
        // Book a table that respects the saved allergy; notes.spanish holds the card's title.
        { at: C.approve, node: (t) => (
          <ApprovalCard t={t} at={C.approve} approveAt={C.allow} kind="Checkout" title={s("notes.spanish")}
            rows={[[s("list.0.k"), s("list.0.v")], [s("list.2.k"), s("list.2.v")]]} doneLabel={s("doneLabel")} />
        ) },
        { at: C.reply, text: s("answer") },
      ],
      doneAt: C.done,
      doneLabel: s("doneLabel"),
    },
  };
});
