import { AppTile, Ico } from "../icons";
import { ApprovalCard, Chip, ResultCard, Spinner, cx, sendAt } from "../kit";
import { HOLD, type Scene } from "./types";
import { Swap } from "../swap";
import { localized } from "../i18n";


export function SeatMap({ t, pickAt, compact }: { t: number; pickAt: number; compact?: boolean }) {
  const rows = compact ? [13, 14, 15] : [11, 12, 13, 14, 15, 16, 17];
  const taken = new Set(["11A", "11B", "11D", "12C", "12D", "12E", "13A", "13F", "14A", "14B", "14D", "14E", "15C", "15D", "16B", "16E", "16F", "17A", "17C"]);
  const size = compact ? 15 : 22;
  return (
    <div className="inline-flex flex-col gap-[3px]" dir="ltr" aria-hidden>
      {rows.map((r) => (
        <div key={r} className="flex items-center gap-[3px]">
          <span className="w-4 text-end text-[9px] tabular-nums text-(--d-muted)">{r}</span>
          {["A", "B", "C", "", "D", "E", "F"].map((c, i) => {
            if (!c) return <span key={i} style={{ width: size * 0.5 }} />;
            const id = `${r}${c}`;
            const picked = id === "14C" && t >= pickAt;
            return (
              <span key={i} className={cx("rounded-[4px] border dm-t", picked ? "border-(--d-iris) bg-(--d-iris) shadow-[0_0_0_3px_var(--d-iris-soft)]" : taken.has(id) ? "border-transparent bg-(--d-line) opacity-60" : "border-(--d-line) bg-(--d-cloud)", id === "14C" && t >= pickAt - 500 && t < pickAt && "dm-press")}
                style={{ width: size, height: size * 0.9 }} />
            );
          })}
        </div>
      ))}
    </div>
  );
}

export const travel = localized((tr): Scene => {
const s = tr.sub("demos.scenes.travel");
const prompt = s("prompt");
const S = sendAt(prompt);
const T = {
  search: S + 700, results: S + 1300, prefs: S + 2500, pick: S + 3300, flightCard: S + 3700, seats: S + 4700, seatPick: S + 6000,
  seatCard: S + 6400, approve: S + 7300, allow: S + 9300, booked: S + 9500, cal: S + 10300, reply: S + 10000, done: S + 11600,
};

const FLIGHTS = [
  { dep: "7:15", arr: "23:50", via: s("flights.0.via"), air: s("flights.0.air"), price: s("flights.0.price") },
  { dep: "8:05", arr: "22:15", via: s("flights.1.via"), air: s("flights.1.air"), price: s("flights.1.price") },
  { dep: "8:50", arr: "23:55", via: s("flights.2.via"), air: s("flights.2.air"), price: s("flights.2.price") },
];

function Surface({ t }: { t: number }) {
  const stage = t < T.seats ? "results" : t < T.booked ? "seats" : "booked";
  return (
    <div className="flex h-full flex-col overflow-hidden dm-surface bg-(--d-paper)">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-(--d-line) px-3">
        <span className="flex gap-1" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="size-2 rounded-full bg-(--d-line)" />)}</span>
        <div className="mx-auto flex h-7 min-w-0 max-w-[340px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-(--d-mist) px-3 text-[11.5px] text-(--d-muted)">
          <Ico name="lock" size={11} /><span className="truncate" dir="ltr">skylineair.com/{stage === "results" ? "search" : stage === "seats" ? "seats" : "confirmation"}</span>
        </div>
        <span className="hidden items-center gap-1 rounded-full bg-(--d-iris-soft) px-2 py-0.5 text-[10.5px] font-medium text-(--d-iris-text) @3xl:inline-flex">
          {stage === "booked" ? <Ico name="check" size={10} stroke={2.6} /> : <Spinner size={9} />}{tr("demos.surfaces.driving")}
        </span>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden p-3 @3xl:p-4">
        <Swap k={stage} className="h-full">
        {stage === "results" && (
          <div key="r">
            {/* The idle frame is the airline's search form; Vixi fills it in, then the results land below. */}
            <div className="grid grid-cols-2 gap-1.5 @3xl:grid-cols-4">
              {([[s("form.from"), s("form.fromValue")], [s("form.to"), s("form.toValue")], [s("form.depart"), s("form.departValue")], [s("form.travellers"), s("form.travellersValue")]] as const).map(([k, v], i) => {
                const filled = t >= T.search + i * 150;
                return (
                  <div key={k} className={cx("min-w-0 rounded-xl border px-2.5 py-1.5 leading-tight dm-t", filled ? "border-(--d-line) bg-(--d-cloud)" : "border-(--d-line) bg-(--d-paper)")}>
                    <p className="text-[10.5px] text-(--d-muted)">{k}</p>
                    <p className={cx("truncate text-[12.5px] font-medium", !filled && "text-(--d-muted)")}>{filled ? v : "—"}</p>
                  </div>
                );
              })}
            </div>
            <p className="mt-2.5 text-[12px] text-(--d-muted)">{t >= T.results ? s("results") : t >= T.search ? s("searching") : s("popular")}</p>
            {t < T.results && (
              <ul className="mt-2 flex flex-col gap-1.5" aria-label={s("recent")}>
                {[[s("recentItems.0.a"), s("recentItems.0.b")], [s("recentItems.1.a"), s("recentItems.1.b")]].map(([a, b]) => (
                  <li key={a} className="flex items-center gap-2.5 rounded-xl bg-(--d-mist) px-3 py-2 text-[12px]"><Ico name="search" size={13} className="text-(--d-muted)" /><span className="font-medium">{a}</span><span className="ms-auto text-(--d-muted)">{b}</span></li>
                ))}
              </ul>
            )}
            <ul className="mt-2.5 flex flex-col gap-2">
              {FLIGHTS.map((f, i) => {
                const show = t >= T.results + i * 220;
                const chosen = i === 1 && t >= T.pick;
                const dim = i !== 1 && t >= T.pick;
                return (
                  <li key={f.dep} className={cx("flex items-center gap-3 rounded-[14px] border px-3 py-2.5 dm-t", show ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0", chosen ? "dm-sel border-transparent bg-(--d-cloud)" : "border-(--d-line)", dim && "opacity-45")}>
                    <AppTile app="flights" size={28} />
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className="text-[14px] font-semibold tabular-nums">{f.dep} – {f.arr}</p>
                      <p className="truncate text-[11.5px] text-(--d-muted)">{f.air} · {f.via}</p>
                    </div>
                    <p className="text-[13.5px] font-semibold tabular-nums">{f.price}</p>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {stage === "seats" && (
          <div key="s" className="flex h-full flex-col">
            <p className="text-[12px] text-(--d-muted)">{s("chooseSeat")}</p>
            <div className="flex min-h-0 flex-1 items-center justify-center gap-6">
              <div className="rounded-[22px] border border-(--d-line) bg-(--d-cloud) px-4 py-3"><SeatMap t={t} pickAt={T.seatPick} /></div>
              <div className="hidden w-40 flex-col gap-2 text-[12px] @3xl:flex">
                <p className="flex items-center gap-2"><span className="size-3 rounded-[3px] bg-(--d-iris)" />{s("yourSeat")}</p>
                <p className="flex items-center gap-2"><span className="size-3 rounded-[3px] bg-(--d-line)" />{s("taken")}</p>
                <p className={cx("mt-2 rounded-xl bg-(--d-mist) p-2.5 leading-snug dm-t", t >= T.seatPick ? "opacity-100" : "opacity-0")}>{s.rich("seatInfo", { b: (c) => <b>{c}</b>, br: <br />, muted: (c) => <span className="text-(--d-muted)">{c}</span> })}</p>
              </div>
            </div>
          </div>
        )}
        {stage === "booked" && (
          <div key="b" className="flex h-full flex-col gap-3">
            <div className="flex items-center gap-3">
              <span className="inline-flex size-9 items-center justify-center rounded-full bg-(--d-success) text-white"><Ico name="check" size={18} stroke={2.6} /></span>
              <div className="leading-tight"><p className="text-[16px] font-semibold">{s("booked")}</p><p className="text-[12px] text-(--d-muted)">{s("confirmation")}</p></div>
            </div>
            <div className="grid grid-cols-3 gap-2 rounded-[14px] border border-(--d-line) p-3 text-[12px]">
              <div><p className="text-(--d-muted)">{s("grid.flight")}</p><p className="font-semibold">Skyline</p></div>
              <div><p className="text-(--d-muted)">{s("grid.departs")}</p><p className="font-semibold">{s("grid.departsValue")}</p></div>
              <div><p className="text-(--d-muted)">{s("grid.seat")}</p><p className="font-semibold">{s("grid.seatValue")}</p></div>
            </div>
            {t >= T.cal && (
              <div className="dm-land relative">
                <div className="dm-glow-soft absolute inset-2 rounded-2xl" />
                <div className="relative flex items-center gap-3 rounded-[14px] border border-(--d-line) bg-(--d-paper) p-3 shadow-[var(--d-raise)]">
                  <AppTile app="calendar" size={30} />
                  <div className="min-w-0 flex-1 leading-tight">
                    <p className="truncate text-[13px] font-semibold">{s("cal.title")}</p>
                    <p className="truncate text-[11.5px] text-(--d-muted)">{s("cal.sub")}</p>
                  </div>
                  <Chip tone="success">{s("cal.added")}</Chip>
                </div>
              </div>
            )}
            {t >= T.cal + 700 && (
              <div className="dm-rise hidden flex-wrap gap-1.5 @3xl:flex">
                <Chip><Ico name="receipt" size={11} />{s("chips.0")}</Chip>
                <Chip><Ico name="bell" size={11} />{s("chips.1")}</Chip>
                <Chip><Ico name="seat" size={11} />{s("chips.2")}</Chip>
              </div>
            )}
          </div>
        )}
        </Swap>
      </div>
    </div>
  );
}

return {
  app: "browser",
  appLabel: tr("demos.ui.apps.browser"),
  duration: T.done + HOLD,
  Surface,
  moments: { cards: T.approve - 50 },
  chat: {
    prompt,
    status: [[T.search, s("status.0")], [T.prefs, s("status.1")], [T.seats, s("status.2")], [T.approve, s("status.3")], [T.allow, s("status.4")], [T.booked, s("status.5")]],
    steps: [
      { label: s("steps.0"), at: T.search, done: T.prefs },
      { label: s("steps.1"), at: T.prefs, done: T.pick },
    ],
    blocks: [
      { at: T.prefs + 300, node: () => <div className="flex flex-wrap gap-1.5"><Chip tone="prism"><Ico name="sparkle" size={10} />{s("prefs.0")}</Chip><Chip tone="prism"><Ico name="sparkle" size={10} />{s("prefs.1")}</Chip></div> },
      {
        at: T.flightCard,
        node: () => (
          <ResultCard icon={<AppTile app="flights" size={30} />} title="Skyline" sub={s("flightCard")} right={<span className="text-[13px] font-semibold tabular-nums">{s("flights.1.price")}</span>} />
        ),
      },
      {
        at: T.seats,
        node: (t) => (
          <ResultCard icon={<AppTile app="browser" size={30} />} title={<>{tr("demos.ui.apps.browser")} · {t < T.seatPick ? s("seatCard.selecting") : s("seatCard.picked")}</>} sub={s("seatCard.sub")} right={<span className="hidden rounded-full border border-(--d-line) px-2 py-0.5 text-[11px] font-medium @min-[340px]:inline">{s("seatCard.open")}</span>} />
        ),
      },
      {
        at: T.approve,
        node: (t) => (
          <ApprovalCard t={t} at={T.approve} approveAt={T.allow} kind="Checkout" title={s("approval.title")}
            rows={[[s("approval.payWith"), "Visa •••• 4242"], [s("approval.total"), s("flights.1.price")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ),
      },
      { at: T.reply, text: s("answer") },
    ],
    doneAt: T.done,
    doneLabel: s("doneLabel"),
  },
};
});
