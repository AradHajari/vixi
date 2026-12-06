/**
 * The devices films (D2, round 3) on the phone ↔ Mac stage (../devices-stage.tsx): you ask on your phone, the
 * request rides a thin line to your Mac, the Mac shows Vixi doing it, the result rides back and lands on the phone.
 * No orb, no hub, no mascot on the stage. In the phone variant (chat only) a slim strip shows the same rides.
 *
 * Localized (components/demos/i18n.ts). Copy: demos.scenarios.devices.<a|b|c>, shared stage UI: demos.devices.
 * File names, folder names and search queries stay as they are (they're names on disk).
 */
import { localized } from "../i18n";
import { Ico } from "../icons";
import { ApprovalCard, CPS, ResultCard, Spinner, TYPE_AT, cx, sendAt, type ChatStep } from "../kit";
import { HOLD } from "../scenes/types";
import { prog } from "../timeline";
import { DevicesStage, DocLines, Finder, MacPreview, PhoneAsk, PhoneFile, PhoneThread, RelayStrip, TRIP_LAND, type FinderRow, type Trip } from "../devices-stage";
import { pills } from "./code-cart";
import { scenarioMeta } from "./meta";
import { RAction, RCard } from "./reel-kit";
import type { ScenarioScene } from "./types";

const Pdf = ({ size = 30 }: { size?: number }) => (
  <span className="inline-flex shrink-0 items-center justify-center rounded-[5px] bg-(--d-danger-soft) font-bold text-(--d-danger-text)" style={{ height: size, width: size * 0.84, fontSize: size * 0.28 }}>PDF</span>
);

/* ---------- devices.a: at the airport, the boarding pass is on your Mac at home: find it, check in, send it to your phone ---------- */

export const devicesA = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.devices.a");
  const d = tr.sub("demos.devices");
  const pA = scenarioMeta("devices.a", tr).prompt;
  const SA = sendAt(pA);
  const A = {
    out: SA + 100, search: SA + 1500, filter: SA + 2300, hit: SA + 2900, open: SA + 3500, fill1: SA + 4200, fill2: SA + 4600,
    ask: SA + 5200, allow: SA + 8600, out2: SA + 8700, sign: SA + 10000, sent: SA + 10900, back: SA + 11200, reply: SA + 12800, done: SA + 14400,
  };
  const ASK_LAND = A.ask + TRIP_LAND;
  const LAND_A = A.back + TRIP_LAND;
  const TRIPS_A: Trip[] = [
    { dir: "out", at: A.out, label: d("trip.request"), icon: "mic" },
    { dir: "back", at: A.ask, label: s("trips.ready"), icon: "doc" },
    { dir: "out", at: A.out2, label: d("trip.approved"), icon: "check" },
    { dir: "back", at: A.back, label: s("trips.signed"), icon: "file" },
  ];
  const ROWS_A: FinderRow[] = [
    { n: "Boarding pass.pdf", k: d("kind.pdfPages", { count: 1 }), hit: true },
    { n: "Hotel booking.pdf", k: d("kind.pdfPages", { count: 2 }) },
    { n: "Trip plan.txt", k: d("kind.text") },
    { n: "Receipts", k: d("kind.folder"), folder: true },
    { n: "Taxes", k: d("kind.folder"), folder: true },
  ];

  function MacA({ t }: { t: number }) {
    const sig = prog(t, A.sign, A.sign + 900);
    return (
      <>
        <Finder t={t} folder={d("finder.documents")} place="documents" query="boarding" queryAt={A.search} rows={ROWS_A} filterAt={A.filter} hitAt={A.hit} dim={t < A.out + TRIP_LAND} />
        {t >= A.open && (
          <MacPreview title="Boarding pass.pdf" foot={t >= A.sent
            ? <span className="dm-fade flex items-center gap-1 font-medium text-(--d-success-text)"><Ico name="check" size={10} stroke={3} />{s("mac.sent")}</span>
            : t >= A.out2 + TRIP_LAND ? <span className="flex items-center gap-1 text-(--d-muted)"><Spinner size={9} />{s("mac.signing")}</span>
            : t >= A.ask ? <span className="text-(--d-muted)">{s("mac.waiting")}</span>
            : <span className="flex items-center gap-1 text-(--d-muted)"><Spinner size={9} />{s("mac.filling")}</span>}>
            <p className="text-[11px] font-semibold">{s("mac.docTitle")}</p>
            <div className="mt-1"><DocLines widths={[92, 76]} /></div>
            <div className="mt-1.5 grid grid-cols-2 gap-2 text-[9px]">
              {([[s("mac.name"), s("mac.nameValue"), A.fill1], [s("mac.date"), s("mac.dateValue"), A.fill2]] as const).map(([k, v, at]) => (
                <div key={k} className={cx("rounded-[4px] border px-1.5 py-1 dm-t", t >= at ? "border-(--d-iris) bg-(--d-iris-soft)" : "border-(--d-line)")}>
                  <p className="text-(--d-muted)">{k}</p><p className="h-3 font-semibold">{t >= at ? v : ""}</p>
                </div>
              ))}
            </div>
            <div className="relative mt-1.5 h-[28px] rounded-[4px] border border-dashed border-(--d-line)">
              <span className="absolute start-1.5 top-1 text-[8px] text-(--d-muted)">{s("mac.signature")}</span>
              <span className="absolute inset-x-1.5 bottom-1 flex items-center gap-1 text-[9px] font-semibold dm-t" style={{ opacity: sig }}><Pdf size={11} />Boarding pass.pdf</span>
            </div>
          </MacPreview>
        )}
      </>
    );
  }

  return {
    app: "mac",
    appLabel: d("appLabel"),
    duration: A.done + HOLD,
    moments: { done: A.done },
    Surface: ({ t }) => (
      <DevicesStage t={t} trips={TRIPS_A}
        phone={(t) => (
          <PhoneThread t={t} prompt={pA} typeAt={TYPE_AT} cps={CPS} sentAt={SA} voice
            status={[[A.out, ASK_LAND, d("status.workingOnMac")], [A.allow, LAND_A, s("phone.signing")]]}
            cards={[
              [ASK_LAND, (t) => <PhoneAsk t={t} title={s("phone.ask")} action={s("phone.action")} pressAt={A.allow} done={d("approved")} />],
              [LAND_A, () => <PhoneFile name="Boarding pass.pdf" meta={s("phone.fileMeta")} note={s("phone.fileNote")} />],
            ]} />
        )}
        mac={(t) => <MacA t={t} />}
      />
    ),
    chat: {
      prompt: pA,
      voice: true,
      status: [[SA, d("status.heard")], [A.search, d("status.searching")], [A.open, s("status.filling")], [ASK_LAND, d("status.wait")], [A.out2, s("status.signing")], [A.back, s("status.copy")]],
      steps: [],
      blocks: [
        { at: A.out, only: "phone", node: (t) => <RelayStrip t={t} trips={TRIPS_A} /> },
        { at: A.search, node: pills([
          { running: d("searchingFor", { query: "boarding" }), label: s("steps.found"), at: A.search, done: A.open },
          { running: s("status.filling"), label: s("steps.filled"), at: A.open, done: A.ask },
        ] satisfies ChatStep[]) },
        { at: A.ask, node: () => <ResultCard icon={<Pdf />} title="Boarding pass.pdf" sub={s("card.sub")} /> },
        { at: ASK_LAND, node: (t) => (
          <ApprovalCard t={t} at={ASK_LAND} approveAt={A.allow} kind="Send" title={s("approval.title")}
            rows={[[s("approval.document"), "Boarding pass.pdf"], [s("approval.sendTo"), s("approval.sendToValue")]]} allowLabel={s("approval.allow")} doneLabel={d("approvedOnPhone")} />
        ) },
        { at: A.out2, node: pills([
          { running: s("phone.signing"), label: s("steps.signed"), at: A.out2, done: A.sent },
          { running: s("status.copy"), label: s("steps.copy"), at: A.back, done: LAND_A },
        ]) },
        { at: A.reply, text: s("reply") },
      ],
      doneAt: A.done,
      doneLabel: s("doneLabel"),
    },
  };
});

/* ---------- devices.b: client call in 5 minutes, the deck is on your laptop: numbers, PDF, send to client and phone, link in the invite ---------- */

export const devicesB = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.devices.b");
  const a = tr.sub("demos.scenarios.devices.a");
  const d = tr.sub("demos.devices");
  const pB = scenarioMeta("devices.b", tr).prompt;
  const SB = sendAt(pB);
  const B = { out: SB + 100, search: SB + 1500, filter: SB + 2300, hit: SB + 2900, open: SB + 3500, exported: SB + 5600, ask: SB + 5800, allow: SB + 9200, out2: SB + 9300, sent: SB + 11000, back: SB + 11300, reply: SB + 12900, done: SB + 14500 };
  const ASK_B = B.ask + TRIP_LAND;
  const LAND_B = B.back + TRIP_LAND;
  const PDF = "Client deck.pdf";
  const TRIPS_B: Trip[] = [
    { dir: "out", at: B.out, label: d("trip.request"), icon: "mic" },
    { dir: "back", at: B.ask, label: PDF, icon: "doc" },
    { dir: "out", at: B.out2, label: d("trip.approved"), icon: "check" },
    { dir: "back", at: B.back, label: PDF, icon: "file" },
  ];
  const ROWS_B: FinderRow[] = [
    { n: "Client deck.key", k: "Keynote · 18 slides", hit: true },
    { n: "Deck notes.txt", k: d("kind.text") },
    { n: "Old deck.key", k: "Keynote" },
    { n: "Receipts", k: d("kind.folder"), folder: true },
    { n: "Taxes", k: d("kind.folder"), folder: true },
  ];

  function MacB({ t }: { t: number }) {
    const p = prog(t, B.open + 300, B.exported);
    return (
      <>
        <Finder t={t} folder={d("finder.documents")} place="documents" query="deck" queryAt={B.search} rows={ROWS_B} filterAt={B.filter} hitAt={B.hit} dim={t < B.out + TRIP_LAND} />
        {t >= B.open && (
          <MacPreview title="Client deck.key" foot={t >= B.sent
            ? <span className="dm-fade flex items-center gap-1 font-medium text-(--d-success-text)"><Ico name="check" size={10} stroke={3} />{s("reel.from")}</span>
            : t >= B.out2 + TRIP_LAND ? <span className="flex items-center gap-1 text-(--d-muted)"><Spinner size={9} />{s("status.sending")}</span>
            : t >= B.exported ? <span className="text-(--d-muted)">{s("mac.saved")}</span>
            : <span className="flex items-center gap-2 text-(--d-muted)">{s("mac.exporting")}<span className="h-1 flex-1 overflow-hidden rounded-full bg-(--d-line)"><span className="block h-full rounded-full bg-(--d-ink)" style={{ width: `${p * 100}%`, transition: "width 120ms linear" }} /></span></span>}>
            <div className="mx-auto mt-1 flex aspect-[16/9] w-[78%] flex-col justify-between rounded-[5px] border border-(--d-line) bg-(--d-cloud) p-2.5">
              <p className="text-[11px] font-semibold tracking-[-0.01em]">{s("mac.slideTitle")}</p>
              <DocLines widths={[88, 64]} />
            </div>
          </MacPreview>
        )}
      </>
    );
  }

  return {
    app: "mac",
    appLabel: d("appLabel"),
    duration: B.done + HOLD,
    Surface: ({ t }) => (
      <DevicesStage t={t} trips={TRIPS_B}
        phone={(t) => (
          <PhoneThread t={t} prompt={pB} typeAt={TYPE_AT} cps={CPS} sentAt={SB} voice
            status={[[B.out, ASK_B, d("status.workingOnMac")], [B.allow, LAND_B, s("status.sending")]]}
            cards={[
              [ASK_B, (t) => <PhoneAsk t={t} title={s("rows.deck")} action={s("card.open")} pressAt={B.allow} done={d("approved")} />],
              [LAND_B, () => <PhoneFile name={PDF} meta={s("card.sub")} note={s("reel.from")} />],
            ]} />
        )}
        mac={(t) => <MacB t={t} />}
      />
    ),
    chat: {
      prompt: pB,
      voice: true,
      status: [[SB, d("status.heard")], [B.search, d("status.searching")], [B.open, s("status.saving")], [ASK_B, d("status.wait")], [B.out2, s("status.sending")]],
      steps: [],
      blocks: [
        { at: B.out, only: "phone", node: (t) => <RelayStrip t={t} trips={TRIPS_B} /> },
        { at: B.search, node: pills([
          { running: d("searchingFor", { query: "deck" }), label: s("steps.found"), at: B.search, done: B.open },
          { running: s("status.saving"), label: s("steps.saved"), at: B.open, done: B.exported },
          { running: s("status.saving"), label: s("reel.steps.0"), at: B.exported, done: B.ask },
        ] satisfies ChatStep[]) },
        { at: B.ask, node: () => <ResultCard icon={<Pdf />} title={PDF} sub={s("card.sub")} /> },
        { at: ASK_B, node: (t) => (
          <ApprovalCard t={t} at={ASK_B} approveAt={B.allow} kind="Send" title={s("rows.deck")}
            rows={[[a("approval.document"), PDF], [a("approval.sendTo"), s("phone.fileMeta")]]} allowLabel={s("card.open")} doneLabel={d("approvedOnPhone")} />
        ) },
        { at: B.out2, node: pills([{ running: s("status.sending"), label: s("reel.from"), at: B.out2, done: LAND_B }]) },
        { at: B.reply, text: s("reel.kicker") },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "mac", request: scenarioMeta("devices.a", tr).prompt,
      steps: [a("steps.found"), a("steps.signed")],
      result: (dt) => (
        <RCard app="phone" kicker={d("fromMac")} title="Boarding pass.pdf">
          <div className="mt-3 flex items-center gap-3 rounded-[14px] bg-(--d-mist) p-3">
            <Pdf size={44} />
            <div className="leading-tight"><p className="text-[13.5px] font-semibold">{a("phone.fileMeta")}</p><p className="text-[12px] text-(--d-muted)">{a("card.sub")}</p></div>
          </div>
          <RAction dt={dt} label={a("approval.allow")} done={a("phone.fileNote")} />
        </RCard>
      ),
    },
  };
});

/* ---------- devices.c: check the Mac from your phone, then shut it down ---------- */

export const devicesC = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.devices.c");
  const d = tr.sub("demos.devices");
  const pC = scenarioMeta("devices.c", tr).prompt;
  const SC = sendAt(pC);
  const C = { out: SC + 100, check: SC + 1500, result: SC + 2600, back: SC + 3000, allow: SC + 6400, out2: SC + 6500, dark: SC + 8900, back2: SC + 9100, reply: SC + 10700, done: SC + 12200 };
  const ASK_C = C.back + TRIP_LAND;
  const SHUT = C.out2 + TRIP_LAND;
  const LAND_C = C.back2 + TRIP_LAND;
  const TRIPS_C: Trip[] = [
    { dir: "out", at: C.out, label: s("trips.question"), icon: "send" },
    { dir: "back", at: C.back, label: s("trips.backup"), icon: "check" },
    { dir: "out", at: C.out2, label: s("trips.shutDown"), icon: "check" },
    { dir: "back", at: C.back2, label: s("trips.off"), icon: "check" },
  ];

  function MacC({ t }: { t: number }) {
    if (t >= C.dark) return <div className="dm-fade absolute inset-0 bg-black" />;
    const arrived = t >= C.out + TRIP_LAND;
    return (
      <div className={cx("absolute inset-0 flex items-center justify-center dm-t", arrived ? "opacity-100" : "opacity-50")}>
        <div className="flex w-[82%] flex-col overflow-hidden rounded-[8px] border border-(--d-line) bg-(--d-paper) shadow-[0_12px_30px_-14px_rgba(15,15,40,.3)]">
          <div className="flex h-6 items-center gap-1.5 border-b border-(--d-line) bg-(--d-cloud) px-2">
            <span className="flex gap-1">{[0, 1, 2].map((i) => <span key={i} className="size-[6px] rounded-full bg-(--d-line)" />)}</span>
            <span className="mx-auto text-[9.5px] font-medium text-(--d-muted)">Time Machine</span>
          </div>
          <div className="flex items-center gap-3 px-3 py-3">
            <span className={cx("inline-flex size-9 shrink-0 items-center justify-center rounded-full dm-t", t >= C.result ? "bg-(--d-success) text-white" : "bg-(--d-mist) text-(--d-muted)")}>
              {t >= C.result ? <Ico name="check" size={18} stroke={2.6} className="dm-pop" /> : t >= C.check ? <Spinner size={16} /> : <Ico name="clock" size={17} />}
            </span>
            <div className="min-w-0 leading-tight">
              <p className="text-[11.5px] font-semibold">{t >= C.result ? s("mac.finished") : t >= C.check ? s("mac.checking") : s("mac.drive")}</p>
              <p className="mt-0.5 text-[10px] text-(--d-muted)">{t >= C.result ? s("mac.size") : s("mac.machine")}</p>
            </div>
          </div>
          <div className="border-t border-(--d-line) px-3 py-1.5 text-[9.5px] text-(--d-muted)">
            {t >= SHUT ? <span className="flex items-center gap-1"><Spinner size={9} />{s("mac.shutting")}</span> : t >= C.result ? s("mac.noApps") : s("mac.checkedBy")}
          </div>
        </div>
      </div>
    );
  }

  return {
    app: "mac",
    appLabel: d("appLabel"),
    duration: C.done + HOLD,
    Surface: ({ t }) => (
      <DevicesStage t={t} trips={TRIPS_C}
        phone={(t) => (
          <PhoneThread t={t} prompt={pC} typeAt={TYPE_AT} cps={CPS} sentAt={SC}
            status={[[C.out, ASK_C, s("phone.checking")], [C.allow, LAND_C, s("phone.shutting")]]}
            cards={[
              [ASK_C, (t) => <PhoneAsk t={t} title={s("phone.ask")} action={s("phone.action")} pressAt={C.allow} done={d("approved")} />],
              [LAND_C, () => (
                <div className="max-w-[96%] rounded-[12px] border border-(--d-line) bg-(--d-cloud) p-1.5">
                  <p className="flex items-center gap-1 text-[9.5px] font-semibold"><Ico name="laptop" size={10} />{s("phone.off")}</p>
                  <p className="mt-0.5 text-[8.5px] text-(--d-muted)">{s("phone.offMeta")}</p>
                </div>
              )],
            ]} />
        )}
        mac={(t) => <MacC t={t} />}
      />
    ),
    chat: {
      prompt: pC,
      status: [[C.out, s("status.connecting")], [C.check, s("status.checking")], [ASK_C, d("status.wait")], [C.out2, s("status.shutting")]],
      steps: [],
      blocks: [
        { at: C.out, only: "phone", node: (t) => <RelayStrip t={t} trips={TRIPS_C} /> },
        { at: C.check, node: pills([
          { running: s("steps.checkingTm"), label: s("steps.finished"), at: C.check, done: C.back },
        ]) },
        { at: ASK_C, node: (t) => (
          <ApprovalCard t={t} at={ASK_C} approveAt={C.allow} kind="Computer" title={s("approval.title")} rows={[[s("approval.apps"), s("approval.appsValue")]]} allowLabel={s("phone.action")} doneLabel={d("approvedOnPhone")} />
        ) },
        { at: C.out2, node: pills([{ running: s("steps.shuttingMb"), label: s("phone.off"), at: C.out2, done: LAND_C }]) },
        { at: C.reply, text: s("reply") },
      ],
      doneAt: C.done,
      doneLabel: s("doneLabel"),
    },
  };
});
