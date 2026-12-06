import { AppTile, Ico } from "../icons";
import { ApprovalCard, Chip, Spinner, cx, sendAt } from "../kit";
import { localized } from "../i18n";
import { HOLD, type Scene } from "./types";

export const shopping = localized((tr): Scene => {
const s = tr.sub("demos.scenes.shopping");
const prompt = s("prompt");
const S = sendAt(prompt);
const T = { last: S + 700, stores: S + 1500, prices: S + 2400, pick: S + 3800, approve: S + 4600, allow: S + 6600, placed: S + 6800, reply: S + 7000, done: S + 8400 };

const STORES = [
  { n: s("stores.0.n"), price: s("stores.0.price"), eta: s("stores.0.eta"), ok: false },
  { n: s("stores.1.n"), price: s("stores.1.price"), eta: s("stores.1.eta"), ok: true },
  { n: s("stores.2.n"), price: s("stores.2.price"), eta: s("stores.2.eta"), ok: true },
];

function Surface({ t }: { t: number }) {
  const placed = t >= T.placed;
  return (
    <div className="flex h-full flex-col overflow-hidden dm-surface bg-(--d-paper)">
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
        <AppTile app="store" size={22} />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-[13px] font-semibold">{s("product")}</p>
          <p className="truncate text-[11px] text-(--d-muted)">{s("same")}</p>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 p-2.5 @3xl:gap-2 @3xl:p-4">
        <div className="hidden items-center justify-between px-1 text-[11px] font-medium text-(--d-muted) @3xl:flex"><span>{s("colStore")}</span><span>{s("colPrice")}</span></div>
        {STORES.map((st, i) => {
          const checking = t >= T.stores + i * 250;
          const priced = t >= T.prices + i * 300;
          const chosen = i === 1 && t >= T.pick;
          const dim = i !== 1 && t >= T.pick;
          return (
            <div key={st.n} className={cx("flex items-center gap-3 rounded-[14px] border px-3 py-2 dm-t @3xl:py-2.5", chosen ? "dm-sel border-transparent bg-(--d-cloud)" : "border-(--d-line)", dim && "dm-dim")}>
              <span className="inline-flex size-8 items-center justify-center rounded-[10px] bg-(--d-mist) text-(--d-muted)"><Ico name="store" size={16} /></span>
              <p className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{st.n}</p>
              {priced ? (
                <span className="dm-fade flex items-center gap-2 text-end">
                  <span className={cx("text-[11.5px]", st.ok ? "text-(--d-muted)" : "text-(--d-danger-text)")}>{st.eta}</span>
                  <b className="w-[74px] text-[13.5px] tabular-nums">{st.price}</b>
                </span>
              ) : checking ? <Spinner className="text-(--d-muted)" /> : <span className="text-[11.5px] text-(--d-muted)">{s("notChecked")}</span>}
            </div>
          );
        })}
        <div className={cx("mt-auto dm-t", t >= T.pick ? "opacity-100" : "opacity-0")}>
          {placed ? (
            <div className="dm-land flex items-center gap-3 rounded-[14px] bg-(--d-success-soft) px-3 py-2.5">
              <span className="inline-flex size-7 items-center justify-center rounded-full bg-(--d-success) text-white"><Ico name="check" size={15} stroke={2.6} /></span>
              <div className="leading-tight"><p className="text-[13px] font-semibold">{s("placed")}</p><p className="text-[11.5px] text-(--d-muted)">{s("arrives")}</p></div>
            </div>
          ) : (
            <p className="flex items-center gap-1.5 px-1 text-[12px] text-(--d-muted)"><Ico name="bolt" size={13} className="text-(--d-iris)" />{s("cheapest")}</p>
          )}
        </div>
      </div>
    </div>
  );
}

return {
  app: "store",
  appLabel: s("appLabel"),
  duration: T.done + HOLD,
  Surface,
  chat: {
    prompt,
    status: [[T.last, s("status.0")], [T.stores, s("status.1")], [T.approve, s("status.2")], [T.allow, s("status.3")]],
    steps: [
      { label: s("steps.0"), at: T.last, done: T.stores },
      { label: s("steps.1"), at: T.stores, done: T.pick },
    ],
    blocks: [
      {
        at: T.approve,
        node: (t) => (
          <ApprovalCard t={t} at={T.approve} approveAt={T.allow} kind="Checkout" title={s("approval.title")}
            merchant={{ app: "store", name: s("stores.1.n"), sub: s("approval.sub") }}
            rows={[[s("approval.payWith"), "Visa •••• 4242"], [s("approval.total"), s("stores.1.price")]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ),
      },
      { at: T.reply, text: s("answer") },
    ],
    doneAt: T.done,
    doneLabel: s("doneLabel"),
  },
};
});
