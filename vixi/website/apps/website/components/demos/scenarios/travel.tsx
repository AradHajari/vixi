import { localized } from "../i18n";
import { AppTile, Ico } from "../icons";
import { ApprovalCard, Chip, ResultCard, cx, sendAt } from "../kit";
import { HOLD } from "../scenes/types";
import { scenarioMeta } from "./meta";
import { RAction, RCard } from "./reel-kit";
import { BrowserWindow, Check, Landed, Rows } from "./surfaces";
import type { ScenarioScene } from "./types";
import { Swap } from "../swap";

type Option = { t: string; s: string; p: string };

/* ---------- travel.b: cancelled flight, rebook and tell the hotel ---------- */

export const travelB = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.travel.b");
  const pB = scenarioMeta("travel.b", tr).prompt;
  const SB = sendAt(pB);
  const B = { read: SB + 700, search: SB + 1500, results: SB + 2100, pick: SB + 3300, approve: SB + 4000, allow: SB + 6000, booked: SB + 6200, hotel: SB + 6900, reply: SB + 7400, done: SB + 8800 };
  const copy = tr.raw<Option[]>("demos.scenarios.travel.b.options");
  const OPTS = [
    { k: "a", ...copy[0], extra: false },
    { k: "b", ...copy[1], extra: false },
    { k: "c", ...copy[2], extra: true },
  ];
  return {
    app: "browser",
    appLabel: s("appLabel"),
    duration: B.done + HOLD,
    Surface: ({ t }) => {
      const stage = t < B.search ? "trip" : t < B.booked ? "options" : "booked";
      return (
        <BrowserWindow url={`skylineair.com/${stage === "trip" ? "trips" : stage === "options" ? "rebook" : "trips/updated"}`} done={stage === "booked"}>
          <Swap k={stage} className="h-full">
          {stage === "trip" && (
            <div key="trip" className="flex flex-col gap-2.5">
              <p className="text-[12px] text-(--d-muted)">{s("trip.label")}</p>
              <div className="rounded-[14px] border border-(--d-line) p-3">
                <div className="flex items-center gap-3">
                  <AppTile app="flights" size={30} />
                  <div className="min-w-0 flex-1 leading-tight"><p className="text-[14px] font-semibold tabular-nums">{s("trip.flight")}</p><p className="text-[11.5px] text-(--d-muted)">{s("trip.route")}</p></div>
                  <Chip tone="danger">{s("trip.cancelled")}</Chip>
                </div>
                <p className={cx("mt-2.5 rounded-xl bg-(--d-mist) px-2.5 py-2 text-[12px] leading-[17px] dm-t", t >= B.read ? "opacity-100" : "opacity-60")}>{s("trip.notice")}</p>
              </div>
              <div className="flex items-center gap-3 rounded-[14px] border border-(--d-line) px-3 py-2.5">
                <Ico name="store" size={16} className="text-(--d-muted)" />
                <div className="min-w-0 flex-1 leading-tight"><p className="text-[13px] font-semibold">{s("trip.hotel")}</p><p className="text-[11.5px] text-(--d-muted)">{s("trip.hotelSub")}</p></div>
              </div>
            </div>
          )}
          {stage === "options" && (
            <div key="opt">
              <p className="text-[12px] text-(--d-muted)">{t >= B.results ? s("optionsTitle") : s("optionsFinding")}</p>
              <Rows t={t} className="mt-2.5" rows={OPTS.map((o, i) => ({
                key: o.k, at: B.results + i * 220, pickAt: i === 0 ? B.pick : undefined, dimAt: i !== 0 ? B.pick : undefined,
                lead: <AppTile app="flights" size={28} />, title: <span className="tabular-nums">{o.t}</span>, sub: o.s,
                right: <span className={cx("text-[12.5px] font-semibold", o.extra && "text-(--d-muted)")}>{o.p}</span>,
              }))} />
            </div>
          )}
          {stage === "booked" && (
            <div key="bk" className="flex h-full flex-col gap-3">
              <div className="flex items-center gap-3"><Check size={36} /><div className="leading-tight"><p className="text-[16px] font-semibold">{s("booked.title")}</p><p className="text-[12px] text-(--d-muted)">{s("booked.sub")}</p></div></div>
              <div className="grid grid-cols-3 gap-2 rounded-[14px] border border-(--d-line) p-3 text-[12px]">
                <div><p className="text-(--d-muted)">{s("booked.departs")}</p><p className="font-semibold">{s("booked.departsAt")}</p></div>
                <div><p className="text-(--d-muted)">{s("booked.arrives")}</p><p className="font-semibold">{s("booked.arrivesAt")}</p></div>
                <div><p className="text-(--d-muted)">{s("booked.fare")}</p><p className="font-semibold">{s("booked.fareValue")}</p></div>
              </div>
              {t >= B.hotel && <Landed icon={<AppTile app="gmail" size={30} />} title={s("booked.emailed")} sub={s("booked.emailedSub")} right={<Chip tone="success">{s("booked.sent")}</Chip>} />}
            </div>
          )}
          </Swap>
        </BrowserWindow>
      );
    },
    chat: {
      prompt: pB,
      status: [[B.read, s("status.read")], [B.search, s("status.search")], [B.approve, s("status.wait")], [B.allow, s("status.rebook")], [B.booked, s("status.hotel")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: B.read, done: B.search },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: B.search, done: B.pick },
      ],
      blocks: [
        { at: B.pick + 100, node: () => <ResultCard icon={<AppTile app="flights" size={30} />} title={s("card.title")} sub={s("card.sub")} right={<span className="text-[12px] font-semibold">{s("card.fee")}</span>} /> },
        { at: B.approve, node: (t) => (
          <ApprovalCard t={t} at={B.approve} approveAt={B.allow} kind="Change" title={s("approval.title")}
            rows={[[s("approval.fareLabel"), s("approval.fare")], [s("approval.noteLabel"), s("approval.note")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ) },
        { at: B.reply, text: s("answer") },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
    reel: {
      label: s("reel.label"), app: "flights", request: s("reel.request"),
      steps: [s("reel.steps.0"), s("reel.steps.1")],
      result: (dt) => (
        <RCard app="flights" kicker={s("reel.kicker")} title={s("reel.title")}>
          <RAction dt={dt} label={s("reel.action")} done={s("reel.actionDone")} />
        </RCard>
      ),
    },
  };
});

/* ---------- travel.c: a hotel near the venue, within budget (coming soon) ---------- */

export const travelC = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.travel.c");
  const pC = scenarioMeta("travel.c", tr).prompt;
  const SC = sendAt(pC);
  const C = { search: SC + 700, results: SC + 1300, filter: SC + 2700, rank: SC + 3700, approve: SC + 4500, allow: SC + 6500, reply: SC + 6800, done: SC + 8400 };
  const copy = tr.raw<Array<{ n: string; w: string }>>("demos.scenarios.travel.c.hotels");
  const HOTELS = [
    { k: "meridian", ...copy[0], p: "$210", out: true },
    { k: "pier", ...copy[1], p: "$139", out: false },
    { k: "alder", ...copy[2], p: "$129", out: false },
    { k: "cedar", ...copy[3], p: "$119", out: false },
    { k: "seaview", ...copy[4], p: "$99", out: true },
  ];
  return {
    app: "browser",
    appLabel: s("appLabel"),
    duration: C.done + HOLD,
    Surface: ({ t }) => (
      <BrowserWindow url={s("surface.url")} done={t >= C.rank}>
        <div className="flex flex-wrap items-center gap-1.5">
          <Chip>{s("surface.dates")}</Chip>
          <Chip tone={t >= C.filter ? "iris" : "plain"}>{s("surface.budget")}</Chip>
          <Chip tone={t >= C.filter ? "iris" : "plain"}>{s("surface.walk")}</Chip>
        </div>
        <p className="mt-2.5 text-[12px] text-(--d-muted)">{t >= C.rank ? s("surface.match") : t >= C.results ? s("surface.near") : t >= C.search ? s("surface.searching") : s("surface.venue")}</p>
        <Rows t={t} className="mt-2" rows={HOTELS.map((h, i) => ({
          key: h.k, at: C.results + i * 180, dimAt: h.out ? C.filter : undefined, pickAt: h.k === "pier" ? C.rank : undefined,
          lead: <span className="inline-flex size-8 items-center justify-center rounded-[10px] bg-(--d-mist) text-(--d-muted)"><Ico name="store" size={16} /></span>,
          title: h.n, sub: h.w, right: <b className={cx("text-[13px] tabular-nums", h.out && "text-(--d-muted) line-through")}>{h.p}</b>,
        }))} />
      </BrowserWindow>
    ),
    chat: {
      prompt: pC,
      status: [[C.search, s("status.search")], [C.filter, s("status.filter")], [C.rank, s("status.rank")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: C.search, done: C.filter },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: C.filter, done: C.rank },
      ],
      blocks: [
        // Book the stays with your OK (hotel booking is still coming soon); soonBooking holds the card's title.
        { at: C.approve, node: (t) => (
          <ApprovalCard t={t} at={C.approve} approveAt={C.allow} kind="Checkout" title={s("soonBooking")}
            merchant={{ app: "browser", name: s("card.title"), sub: s("card.sub") }} doneLabel={s("doneLabel")} />
        ) },
        { at: C.reply, text: s("answer") },
      ],
      doneAt: C.done,
      doneLabel: s("doneLabel"),
    },
  };
});

/* ---------- travel.d: switch to an aisle seat on a booked flight ---------- */

export const travelD = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.travel.d");
  const pD = scenarioMeta("travel.d", tr).prompt;
  const SD = sendAt(pD);
  const D = { open: SD + 700, map: SD + 1500, seats: SD + 1900, pick: SD + 3000, approve: SD + 3300, change: SD + 5000, moved: SD + 6000, reply: SD + 6400, done: SD + 8000 };
  const copy = tr.raw<Array<{ n: string; s: string; p: string }>>("demos.scenarios.travel.d.seats");
  const SEATS = [
    { k: "14C", ...copy[0], extra: false },
    { k: "19D", ...copy[1], extra: false },
    { k: "4C", ...copy[2], extra: true },
  ];
  return {
    app: "flights",
    appLabel: s("appLabel"),
    duration: D.done + HOLD,
    Surface: ({ t }) => (
      <BrowserWindow url={`skylineair.com/trips/${t >= D.map ? "seats" : ""}`} done={t >= D.moved}>
        <p className="text-[12px] text-(--d-muted)">{s("surface.flight")}</p>
        <div className="mt-2.5 flex items-center gap-3 rounded-[14px] border border-(--d-line) px-3 py-2.5">
          <AppTile app="flights" size={28} />
          <div className="min-w-0 flex-1 leading-tight"><p className="text-[13px] font-semibold tabular-nums">{t >= D.moved ? s("surface.seatNew") : s("surface.seatOld")}</p><p className="text-[11.5px] text-(--d-muted)">{s("surface.cabin")}</p></div>
          {t >= D.moved && <Chip tone="success">{s("surface.changed")}</Chip>}
        </div>
        <p className="mt-3 text-[12px] text-(--d-muted)">{t >= D.seats ? s("surface.open") : t >= D.map ? s("surface.loading") : ""}</p>
        <Rows t={t} className="mt-2" rows={SEATS.map((x, i) => ({
          key: x.k, at: D.seats + i * 200, pickAt: i === 0 ? D.pick : undefined, dimAt: i !== 0 ? D.pick : undefined,
          lead: <span className="inline-flex size-8 items-center justify-center rounded-[10px] bg-(--d-mist) text-(--d-muted)"><Ico name="seat" size={16} /></span>,
          title: x.n, sub: x.s, right: <span className={cx("text-[12.5px] font-semibold", x.extra && "text-(--d-muted)")}>{x.p}</span>,
        }))} />
      </BrowserWindow>
    ),
    chat: {
      prompt: pD,
      status: [[D.open, s("status.open")], [D.map, s("status.map")], [D.change, s("status.change")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: D.open, done: D.pick },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: D.change, done: D.moved },
      ],
      blocks: [
        { at: D.approve, node: (t) => (
          <ApprovalCard t={t} at={D.approve} approveAt={D.change} kind="Change" title={s("card.title")}
            rows={[[s("card.sub"), s("card.fee")]]} doneLabel={s("surface.changed")} />
        ) },
        { at: D.reply, text: s("answer") },
      ],
      doneAt: D.done,
      doneLabel: s("doneLabel"),
    },
  };
});
