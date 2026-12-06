import { localized } from "../i18n";
import { ApprovalCard, HUES, ResultCard, sendAt } from "../kit";
import { HOLD } from "../scenes/types";
import { scenarioMeta } from "./meta";
import { RAction, RCard } from "./reel-kit";
import { Lit, MailSurface } from "./surfaces";
import type { ScenarioScene } from "./types";

/* ---------- email.b: reply to the landlord with last year's lease terms ---------- */

export const emailB = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.email.b");
  const pB = scenarioMeta("email.b", tr).prompt;
  const SB = sendAt(pB);
  const B = { search: SB + 700, results: SB + 1300, hit: SB + 1900, open: SB + 2400, l1: SB + 2900, l2: SB + 3200, l3: SB + 3500, l4: SB + 3800, draft: SB + 4500, type: SB + 4700, approve: SB + 8600, allow: SB + 10600, sent: SB + 10800, reply: SB + 11000, done: SB + 12400 };
  const REPLY_B = s("reply");
  const ruth = s("ruth");
  return {
    app: "gmail",
    appLabel: "Gmail",
    duration: B.done + HOLD,
    Surface: ({ t }) => (
      <MailSurface t={t} label={s("surface.label")} count={(t) => (t >= B.results ? s("surface.results") : s("surface.unread"))}
        query={{ text: s("surface.query"), at: B.search }}
        rows={[
          { from: ruth, subj: s("rows.0.subj"), time: s("rows.0.time"), hue: HUES.sand, unread: true },
          { from: s("rows.1.from"), subj: s("rows.1.subj"), time: s("rows.1.time"), hue: HUES.sky, until: B.results },
          { from: s("rows.2.from"), subj: s("rows.2.subj"), time: s("rows.2.time"), hue: HUES.mint, until: B.results },
          { from: s("rows.3.from"), subj: s("rows.3.subj"), time: s("rows.3.time"), hue: HUES.rose, until: B.results },
          { from: ruth, subj: s("rows.4.subj"), time: s("rows.4.time"), hue: HUES.sand, at: B.results, hitAt: B.hit },
        ]}
        open={{
          at: B.open, from: ruth, hue: HUES.sand, subject: s("rows.4.subj"), date: s("rows.4.time"),
          body: (t) => (
            <>
              <p>{s("open.intro")}</p>
              <ul className="mt-2 flex flex-col gap-1">
                <li>{s.rich("open.term", { lit: (c) => <Lit t={t} at={B.l1}>{c}</Lit> })}</li>
                <li>{s.rich("open.rent", { lit: (c) => <Lit t={t} at={B.l2}>{c}</Lit> })}</li>
                <li>{s.rich("open.parking", { lit: (c) => <Lit t={t} at={B.l3}>{c}</Lit> })}</li>
                <li>{s.rich("open.notice", { lit: (c) => <Lit t={t} at={B.l4}>{c}</Lit> })}</li>
              </ul>
              <p className="mt-2 text-(--d-muted)">{s("open.sign")}</p>
            </>
          ),
        }}
        draft={{ at: B.draft, typeAt: B.type, to: ruth, subject: s("draftSubject"), text: REPLY_B, sentAt: B.sent }}
      />
    ),
    chat: {
      prompt: pB,
      status: [[B.search, s("status.search")], [B.open, s("status.read")], [B.draft, s("status.draft")], [B.approve, s("status.wait")], [B.allow, s("status.send")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: B.search, done: B.open },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: B.open, done: B.draft },
        { running: s("steps.2.running"), label: s("steps.2.label"), at: B.draft, done: B.approve },
      ],
      blocks: [
        { at: B.approve, node: (t) => (
          <ApprovalCard t={t} at={B.approve} approveAt={B.allow} kind="Send" title={s("approval.title")} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <p className="mt-2 line-clamp-3 rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] leading-[18px]">{REPLY_B}</p>
          </ApprovalCard>
        ) },
        { at: B.reply, text: s("answer") },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "gmail", request: s("reel.request"),
      steps: [s("reel.steps.0"), s("reel.steps.1")],
      result: (dt) => (
        <RCard app="gmail" kicker={s("reel.kicker")} title={s("reel.title")} sub={<span className="line-clamp-2 text-[13px] italic text-(--d-muted)">“{REPLY_B}”</span>}>
          <RAction dt={dt} label={s("reel.action")} done={s("reel.actionDone")} note={s("reel.note")} />
        </RCard>
      ),
    },
  };
});

/* ---------- email.c: find a receipt and forward it to the accountant ---------- */

export const emailC = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.email.c");
  const pC = scenarioMeta("email.c", tr).prompt;
  const SC = sendAt(pC);
  const C = { search: SC + 700, results: SC + 1400, hit: SC + 2100, open: SC + 2600, pdf: SC + 3300, card: SC + 3600, draft: SC + 4300, type: SC + 4500, approve: SC + 6800, allow: SC + 8800, sent: SC + 9000, reply: SC + 9200, done: SC + 10600 };
  const NOTE_C = s("note");
  const store = s("store");
  const nadia = s("nadia");
  const FILE = "Invoice-1042.pdf";
  return {
    app: "gmail",
    appLabel: "Gmail",
    duration: C.done + HOLD,
    Surface: ({ t }) => (
      <MailSurface t={t} label={s("surface.label")} count={(t) => (t >= C.results ? s("surface.results") : s("surface.search"))}
        query={{ text: s("surface.query"), at: C.search }}
        rows={[
          { from: s("rows.0.from"), subj: s("rows.0.subj"), time: s("rows.0.time"), hue: HUES.sky, until: C.results },
          { from: s("rows.1.from"), subj: s("rows.1.subj"), time: s("rows.1.time"), hue: HUES.violet, until: C.results },
          { from: store, subj: s("rows.2.subj"), time: s("rows.2.time"), hue: HUES.ink, at: C.results, hitAt: C.hit, attach: true },
          { from: store, subj: s("rows.3.subj"), time: s("rows.3.time"), hue: HUES.ink, at: C.results + 150 },
          { from: s("rows.4.from"), subj: s("rows.4.subj"), time: s("rows.4.time"), hue: HUES.peach, at: C.results + 300 },
        ]}
        open={{
          at: C.open, from: store, hue: HUES.ink, subject: s("open.subject"), date: s("rows.2.time"),
          body: (t) => (
            <>
              <p>{s.rich("open.thanks", { lit: (c) => <Lit t={t} at={C.pdf - 300}>{c}</Lit> })}</p>
              <p className="mt-1">{s.rich("open.item", { lit: (c) => <Lit t={t} at={C.pdf - 100}>{c}</Lit> })}</p>
            </>
          ),
          attach: { name: FILE, meta: s("open.attachMeta"), litAt: C.pdf },
        }}
        draft={{ at: C.draft, typeAt: C.type, to: nadia, subject: s("draftSubject"), text: NOTE_C, attach: FILE, sentAt: C.sent, action: s("approval.allow") }}
      />
    ),
    chat: {
      prompt: pC,
      status: [[C.search, s("status.search")], [C.open, s("status.open")], [C.draft, s("status.draft")], [C.approve, s("status.wait")], [C.allow, s("status.send")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: C.search, done: C.open },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: C.open, done: C.draft },
      ],
      blocks: [
        { at: C.card, node: () => (
          <ResultCard icon={<span className="inline-flex h-8 w-7 items-center justify-center rounded-[5px] bg-(--d-danger-soft) text-[8.5px] font-bold text-(--d-danger-text)">PDF</span>}
            title={FILE} sub={s("card.sub")} />
        ) },
        { at: C.approve, node: (t) => (
          <ApprovalCard t={t} at={C.approve} approveAt={C.allow} kind="Send" title={s("approval.title")}
            rows={[[s("approval.to"), nadia], [s("approval.attachment"), FILE]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")}>
            <p className="mt-2 line-clamp-3 rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] leading-[18px]">{NOTE_C}</p>
          </ApprovalCard>
        ) },
        { at: C.reply, text: s("answer") },
      ],
      doneAt: C.done,
      doneLabel: s("doneLabel"),
    },
  };
});
