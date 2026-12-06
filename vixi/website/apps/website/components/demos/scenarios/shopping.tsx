import { localized } from "../i18n";
import { AppTile, Ico } from "../icons";
import { AppWindow, ApprovalCard, Chip, Spinner, sendAt } from "../kit";
import { HOLD } from "../scenes/types";
import { scenarioMeta } from "./meta";
import { Check, Landed, Rows } from "./surfaces";
import type { ScenarioScene } from "./types";

const StoreIcon = () => <span className="inline-flex size-8 items-center justify-center rounded-[10px] bg-(--d-mist) text-(--d-muted)"><Ico name="store" size={16} /></span>;

/* ---------- shopping.b: restock before you run out (coming soon) ---------- */

export const shoppingB = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.shopping.b");
  const pB = scenarioMeta("shopping.b", tr).prompt;
  const SB = sendAt(pB);
  const B = { usual: SB + 700, stores: SB + 1600, pick: SB + 3200, approve: SB + 3900, allow: SB + 5900, placed: SB + 6100, reply: SB + 6300, done: SB + 7800 };
  const copy = tr.raw<Array<{ n: string; s: string; eta: string }>>("demos.scenarios.shopping.b.stores");
  const STORES_B = [
    { k: "amazon", ...copy[0], p: "$520" },
    { k: "target", ...copy[1], p: "$480" },
    { k: "wf", ...copy[2], p: "—" },
  ];
  return {
    app: "store",
    appLabel: s("appLabel"),
    duration: B.done + HOLD,
    Surface: ({ t }) => (
      <AppWindow app="store" title={s("surface.title")} sub={s("surface.sub")}>
        <div className="flex h-full flex-col gap-2 p-2.5 @3xl:p-4">
          <Rows t={t} rows={STORES_B.map((st, i) => ({
            key: st.k, at: B.stores + i * 250, pickAt: st.k === "target" ? B.pick : undefined, dimAt: st.k !== "target" ? B.pick : undefined,
            lead: <StoreIcon />, title: st.n, sub: st.s,
            right: (t: number) => t >= B.stores + 400 + i * 300 ? <span className="dm-fade flex items-center gap-2"><span className="text-[11.5px] text-(--d-muted)">{st.eta}</span><b className="w-[66px] text-end text-[13px] tabular-nums">{st.p}</b></span> : <Spinner className="text-(--d-muted)" />,
          }))} />
          <div className="mt-auto">
            {t >= B.placed && <Landed tone="success" icon={<Check />} title={s("landed.title")} sub={s("landed.sub")} />}
          </div>
        </div>
      </AppWindow>
    ),
    chat: {
      prompt: pB,
      status: [[B.usual, s("status.usual")], [B.stores, s("status.stores")], [B.approve, s("status.wait")], [B.allow, s("status.order")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: B.usual, done: B.stores },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: B.stores, done: B.pick },
      ],
      blocks: [
        { at: B.approve, node: (t) => (
          <ApprovalCard t={t} at={B.approve} approveAt={B.allow} kind="Checkout" title={s("approval.title")} merchant={{ app: "store", name: s("approval.merchant"), sub: s("approval.merchantSub") }}
            rows={[[s("approval.payWith"), "Visa •••• 4242"], [s("approval.totalLabel"), "$480"]]} allowLabel={s("approval.allow")} doneLabel={s("approval.done")} />
        ) },
        { at: B.reply, text: s("answer") },
      ],
      doneAt: B.done,
      doneLabel: s("doneLabel"),
    },
  };
});

/* ---------- shopping.c: a gift within a budget (coming soon) ---------- */

export const shoppingC = localized((tr): ScenarioScene => {
  const s = tr.sub("demos.scenarios.shopping.c");
  const pC = scenarioMeta("shopping.c", tr).prompt;
  const SC = sendAt(pC);
  const C = { recall: SC + 700, search: SC + 1600, short: SC + 3600, approve: SC + 4400, allow: SC + 6400, reply: SC + 6800, done: SC + 8400 };
  const copy = tr.raw<Array<{ n: string; s: string }>>("demos.scenarios.shopping.c.gifts");
  const GIFTS = [
    { k: "shears", ...copy[0], p: "90", late: false },
    { k: "planter", ...copy[1], p: "110", late: false },
    { k: "seeds", ...copy[2], p: "50", late: false },
    { k: "lamp", ...copy[3], p: "400", late: true },
  ];
  return {
    app: "store",
    appLabel: s("appLabel"),
    duration: C.done + HOLD,
    Surface: ({ t }) => (
      <AppWindow app="store" title={s("surface.title")} sub={s("surface.sub")}>
        <div className="flex h-full flex-col gap-2 p-2.5 @3xl:p-4">
          <Rows t={t} rows={GIFTS.map((g, i) => ({
            key: g.k, at: C.search + i * 260, pickAt: g.late ? undefined : C.short + i * 150, dimAt: g.late ? C.short : undefined,
            lead: <AppTile app="store" size={30} />, title: g.n, sub: g.s, right: <b className="text-[13px] tabular-nums">{g.p}</b>,
          }))} />
          <div className="mt-auto">
            {t >= C.allow && <Landed tone="success" icon={<Check />} title={s("soonCheckout")} />}
          </div>
        </div>
      </AppWindow>
    ),
    chat: {
      prompt: pC,
      status: [[C.recall, s("status.recall")], [C.search, s("status.search")], [C.short, s("status.short")], [C.approve, tr("demos.scenarios.shopping.b.status.wait")]],
      steps: [
        { running: s("steps.0.running"), label: s("steps.0.label"), at: C.recall, done: C.search },
        { running: s("steps.1.running"), label: s("steps.1.label"), at: C.search, done: C.short },
      ],
      blocks: [
        { at: C.approve, node: (t) => (
          <ApprovalCard t={t} at={C.approve} approveAt={C.allow} kind="Send" title={s("soon")} allowLabel={tr("demos.ui.kind.Send")} doneLabel={s("doneLabel")}>
            <p className="mt-2 rounded-xl bg-(--d-mist) px-3 py-2 text-[12.5px] leading-[18px]">{s("surface.sub")}</p>
          </ApprovalCard>
        ) },
        { at: C.reply, text: s("answer") },
      ],
      doneAt: C.done,
      doneLabel: s("doneLabel"),
    },
  };
});
