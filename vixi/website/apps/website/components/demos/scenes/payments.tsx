import { AppTile, Ico } from "../icons";
import { ActButton, ApprovalCard, cx, sendAt } from "../kit";
import { PhoneFrame } from "../phone";
import { ease } from "../timeline";
import { localized } from "../i18n";
import { scenarioMeta } from "../scenarios/meta";
import { HOLD, type Scene } from "./types";

export const payments = localized((tr): Scene => {
const s = tr.sub("demos.scenes.payments");
const pay = tr.sub("demos.surfaces.pay");
const prompt = scenarioMeta("payments.a", tr).prompt;
const S = sendAt(prompt);
const T = { fare: S + 700, limits: S + 1500, sheet: S + 2300, press: S + 5000, scan: S + 5300, signed: S + 6700, receipt: S + 8000, reply: S + 8300, done: S + 9800 };

function FaceScan({ t }: { t: number }) {
  const signed = t >= T.signed;
  return (
    <div className="flex flex-col items-center gap-2 py-1">
      <div className={cx("relative flex size-16 items-center justify-center overflow-hidden rounded-[20px] dm-t", signed ? "bg-(--d-success) text-white" : "bg-(--d-mist) text-(--d-iris)")}>
        {!signed && <span className="dm-glow-soft absolute inset-2 rounded-2xl opacity-50" />}
        {signed ? <Ico name="check" size={30} stroke={2.6} className="dm-pop" /> : <Ico name="face" size={34} stroke={1.6} className="relative" />}
        {!signed && <span className="absolute inset-x-2 h-6 bg-gradient-to-b from-transparent via-[color-mix(in_oklab,var(--d-sky)_55%,transparent)] to-transparent" style={{ animation: "dm-scan 1.1s ease-in-out infinite alternate" }} />}
      </div>
      <p className={cx("text-[12.5px] font-medium", signed ? "text-(--d-success-text)" : "text-(--d-muted)")}>{signed ? pay("signed") : pay("faceId")}</p>
    </div>
  );
}

function PayFlow({ t, timing = T }: { t: number; timing?: typeof T }) {
  const Tm = timing;
  const used = 60 + 320 * ease(t, Tm.sheet + 600, Tm.sheet + 1600);
  const receipt = t >= Tm.receipt;
  const rc = receipt ? (
      <div key="rc" className="dm-card-in absolute inset-0 z-10 flex flex-col items-center justify-center bg-(--d-paper) px-5 text-center">
        <span className="inline-flex size-12 items-center justify-center rounded-full bg-(--d-success) text-white"><Ico name="check" size={24} stroke={2.6} /></span>
        <p className="mt-3 text-[13px] text-(--d-muted)">{s("receipt.label")}</p>
        <p className="text-[30px] font-semibold tracking-[-0.03em] tabular-nums">{s("amount")}</p>
        <dl className="mt-3 w-full max-w-[260px] divide-y divide-(--d-line) rounded-2xl bg-(--d-mist) px-3 text-start text-[12px]">
          {[[pay("card"), "Visa •• 4242"], [s("receipt.when"), s("receipt.whenValue")], [s("receipt.reference"), "MND-8F2K"]].map(([k, v]) => (
            <div key={k} className="flex justify-between py-1.5"><dt className="text-(--d-muted)">{k}</dt><dd className="font-medium tabular-nums">{v}</dd></div>
          ))}
        </dl>
        <p className="mt-3 text-[11px] text-(--d-muted)">{s("receipt.foot")}</p>
      </div>
  ) : null;
  const scanning = t >= Tm.scan;
  return (
    <>
    {rc}
    <div className="flex h-full flex-col justify-end">
      <div className="absolute inset-0 bg-[color-mix(in_oklab,var(--d-ink)_18%,transparent)] dm-fade" />
      <div className="dm-sheet relative rounded-t-[26px] bg-(--d-paper) px-4 pb-4 pt-2 @3xl:pb-6 shadow-[0_-10px_40px_-10px_rgba(0,0,0,.25)]">
        <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-(--d-line)" />
        <p className="hidden text-center text-[12px] font-medium text-(--d-muted) @3xl:block">{pay("approve")}</p>
        <div className="mt-2.5 flex items-center gap-2.5">
          <AppTile app="card" size={34} />
          <div className="min-w-0 flex-1 leading-tight">
            <p className="text-[14px] font-semibold">{s("question")}</p>
            <p className="truncate text-[11.5px] text-(--d-muted)">{s("flight")}</p>
          </div>
        </div>
        <dl className="mt-3 divide-y divide-(--d-line) rounded-2xl bg-(--d-mist) px-3 text-[12.5px]">
          <div className="flex items-center justify-between py-2"><dt className="text-(--d-muted)">{pay("card")}</dt><dd className="flex items-center gap-1.5 font-medium"><span className="inline-block h-3 w-5 rounded-[3px] bg-[linear-gradient(135deg,#5b4ff5,#5ec8ff)]" />Visa •• 4242</dd></div>
          <div className="py-2">
            <div className="flex items-center justify-between"><dt className="text-(--d-muted)">{s("thisWeek")}</dt><dd className="font-medium tabular-nums">{pay("used", { used: used.toFixed(0), max: 500 })}</dd></div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-(--d-line)"><div className="h-full rounded-full bg-(--d-ink)" style={{ width: `${(used / 500) * 100}%` }} /></div>
            <p className="mt-1 text-[11px] text-(--d-success-text)">{s("within")}</p>
          </div>
        </dl>
        <div className="mt-2 flex h-[84px] items-center justify-center @3xl:mt-3 @3xl:h-[96px]">
          <div className="dm-stack w-full place-items-center">
            <div className={cx("grid w-full grid-cols-[1fr_2fr] gap-2", scanning && "is-gone")}>
              <ActButton t={t} tone="two" className="h-10 text-[13.5px]">{pay("notNow")}</ActButton>
              <ActButton t={t} at={Tm.press} className="h-10 text-[13.5px]">{s("payButton")}</ActButton>
            </div>
            <div className={cx(!scanning && "is-off")}><FaceScan t={t} /></div>
          </div>
        </div>
      </div>
    </div>
    </>
  );
}

/** The phone's "before" screen: your Trips, with Friday's flight waiting on payment. */
function AppBehind() {
  const rows: Array<[string, string, string]> = [
    [s("trips.hotel.name"), s("trips.hotel.when"), s("trips.hotel.status")],
    [s("trips.ride.name"), s("trips.ride.when"), s("trips.ride.status")],
  ];
  return (
    <div className="absolute inset-0 flex flex-col gap-2 p-3">
      <p className="text-[15px] font-semibold tracking-[-0.01em]">{s("trips.title")}</p>
      <div className="rounded-2xl border border-(--d-line) bg-(--d-cloud) p-3">
        <div className="flex items-center gap-2.5">
          <AppTile app="card" size={28} />
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-[13px] font-semibold">{s("trips.flight.name")}</p>
            <p className="truncate text-[11px] text-(--d-muted)">{s("trips.flight.when")}</p>
          </div>
        </div>
        <p className="mt-2.5 flex items-center justify-between rounded-xl bg-(--d-mist) px-2.5 py-1.5 text-[11.5px]"><span className="text-(--d-muted)">{s("trips.due")}</span><span className="font-medium tabular-nums text-(--d-warn-text)">{s("amount")}</span></p>
      </div>
      {rows.map(([a, b, c]) => (
        <div key={a} className="flex items-center gap-2.5 rounded-xl border border-(--d-line) px-3 py-2">
          <div className="min-w-0 flex-1 leading-tight"><p className="truncate text-[12.5px] font-semibold">{a}</p><p className="truncate text-[11px] text-(--d-muted)">{b}</p></div>
          <span className="text-[11px] text-(--d-muted)">{c}</span>
        </div>
      ))}
    </div>
  );
}

function Surface({ t }: { t: number }) {
  const sheet = t >= T.sheet;
  return (
    <div className="relative h-full">
      {/* phones: the sheet fills the pane */}
      <div className="relative h-full overflow-hidden dm-surface bg-(--d-paper) @3xl:hidden">
        <AppBehind />
        {sheet && <PayFlow t={t} />}
      </div>
      {/* desktop: on your phone */}
      <div className="hidden h-full items-center justify-center gap-10 @3xl:flex">
        <ul className="flex w-[190px] flex-col gap-4 text-[13px] leading-snug">
          {[["card", s("bullets.0")], ["shield", s("bullets.1")], ["lock", s("bullets.2")]].map(([i, x], k) => (
            <li key={i} className={cx("flex gap-2.5 dm-t", t >= T.sheet + k * 300 ? "opacity-100" : "opacity-0")}>
              <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-(--d-paper) text-(--d-iris) shadow-[var(--d-raise)]"><Ico name={i} size={14} /></span>
              <span className="pt-1 text-(--d-muted)">{x}</span>
            </li>
          ))}
        </ul>
        <PhoneFrame className="h-full max-h-[500px]">
          <div className="relative h-full">
            <AppBehind />
            {sheet && <PayFlow t={t} />}
          </div>
        </PhoneFrame>
      </div>
    </div>
  );
}

return {
  app: "card",
  appLabel: s("appLabel"),
  duration: T.done + HOLD,
  Surface,
  chat: {
    prompt,
    status: [[T.fare, s("status.0")], [T.limits, s("status.1")], [T.sheet, s("status.2")], [T.scan, s("status.3")], [T.signed, s("status.4")]],
    steps: [
      { label: s("steps.0"), at: T.fare, done: T.limits },
      { label: s("steps.1"), at: T.limits, done: T.sheet },
      { label: s("steps.2"), at: T.sheet, done: T.signed },
    ],
    blocks: [
      { at: T.sheet + 300, text: s("sent") },
      // On the phone itself the approval sheet is part of the thread: the green Pay button, then Face ID.
      { at: T.sheet + 900, only: "phone", node: (t) => (
        <ApprovalCard t={t} at={T.sheet + 900} approveAt={T.press} kind="Payment" title={s("approval.title")}
          rows={[[s("approval.flight"), s("approval.flightValue")], [pay("card"), "Visa •• 4242"], [s("approval.total"), s("amount")]]} allowLabel={s("payButton")} doneLabel={s("approval.done")} />
      ) },
      { at: T.reply, text: s("answer") },
    ],
    doneAt: T.done,
    doneLabel: s("doneLabel"),
  },
};
});
