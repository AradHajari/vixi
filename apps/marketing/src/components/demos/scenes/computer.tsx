import { cx } from "../../../ui/cx";
import { Ico } from "../icons";
import { AppWindow, ApprovalCard, CheckChip, Chip, HOLD, sendAt } from "../kit";
import { typed } from "../timeline";
import type { SceneScript } from "./types";

const SPEND = [
  [4120, 3870],
  [4120, 4050],
  [4120, 3980],
  [4120, 4310],
];
const NOVEMBER = [4300, 4184];
const usd = (amount: number) => `$${amount.toLocaleString("en-US")}`;
const LEFT = usd(
  [...SPEND, NOVEMBER].reduce((left, [budget = 0, spent = 0]) => left + budget - spent, 0),
);

export const computer: SceneScript = (root) => {
  const t = root.sub("demos.scenes.computer");
  const start = sendAt(t("prompt"));
  const at = {
    find: start + 600,
    read: start + 2000,
    type: start + 3300,
    check: start + 5200,
    approve: start + 6400,
    approved: start + 8400,
    reply: start + 8800,
    done: start + 10600,
  };
  return {
    pose: "idea",
    title: t("title"),
    duration: at.done + HOLD,
    chat: {
      prompt: t("prompt"),
      agent: { app: "codex", name: "Codex" },
      status: [
        [at.find, t("status.find")],
        [at.type, t("status.type")],
        [at.approve, t("status.ask")],
        [at.approved, t("status.save")],
      ],
      blocks: [
        {
          at: at.find,
          steps: [
            {
              app: "computer",
              running: t("steps.0.0"),
              label: t("steps.0.1"),
              at: at.find,
              done: at.read,
            },
            {
              app: "sheet",
              running: t("steps.1.0"),
              label: t("steps.1.1"),
              at: at.read,
              done: at.type,
            },
            {
              app: "sheet",
              running: t("steps.2.0"),
              label: t("steps.2.1"),
              at: at.type,
              done: at.check,
            },
            {
              app: "sheet",
              running: t("steps.3.0"),
              label: t("steps.3.1"),
              at: at.check,
              done: at.approve - 300,
            },
          ],
        },
        {
          at: at.approve,
          node: (now) => (
            <ApprovalCard
              t={now}
              approveAt={at.approved}
              copy={{
                kind: t("approval.kind"),
                title: t("approval.title"),
                rows: [
                  [t("approval.change"), t("approval.row")],
                  [t("approval.left"), LEFT],
                ],
                allow: t("approval.allow"),
                done: t("approval.done"),
              }}
            />
          ),
        },
        { at: at.reply, text: t("reply") },
      ],
      doneAt: at.done,
      doneLabel: t("done"),
    },
    surface: (now) => {
      const lines = t.raw<string[]>("notes.lines");
      return (
        <div className="relative h-full bg-(--d-mist) p-3 @3xl:p-5">
          <div className="absolute inset-x-3 bottom-14 top-3 overflow-hidden rounded-[14px] border border-(--d-line) @3xl:bottom-24 @3xl:left-5 @3xl:right-16 @3xl:top-5">
            <AppWindow
              app="sheet"
              title="Budget.xlsx"
              sub={t("sheet.app")}
              right={
                now >= at.approved ? (
                  <CheckChip className="dm-pop">{t("sheet.saved")}</CheckChip>
                ) : (
                  <Chip tone="iris">{t("sheet.background")}</Chip>
                )
              }
            >
              <table className="w-full table-fixed border-collapse text-[12px] tabular-nums @3xl:text-[13px]">
                <thead>
                  <tr className="bg-(--d-cloud) text-(--d-muted)">
                    {[0, 1, 2].map((i) => (
                      <th
                        key={i}
                        className="border-b border-e border-(--d-line) px-3 py-1.5 text-start font-medium last:border-e-0"
                      >
                        {t(`sheet.columns.${i}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {SPEND.map((row, r) => (
                    <tr
                      key={t(`sheet.months.${r}`)}
                      className={cx(
                        "dm-t",
                        now >= at.read && now < at.type && "bg-(--d-iris-soft)",
                      )}
                    >
                      {[t(`sheet.months.${r}`), ...row.map(usd)].map((cell, c) => (
                        <td
                          key={t(`sheet.columns.${c}`)}
                          className="border-b border-e border-(--d-line) px-3 py-1.5 last:border-e-0 @3xl:py-2"
                        >
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                  <tr>
                    {[t("sheet.months.4"), ...NOVEMBER.map(usd)].map((cell, c) => {
                      const from = at.type + c * 600;
                      const active = now >= from && now < from + 600;
                      return (
                        <td
                          key={cell}
                          className={cx(
                            "h-[31px] border-b border-e border-(--d-line) px-3 py-1.5 font-semibold last:border-e-0 @3xl:h-[37px]",
                            active && "shadow-[inset_0_0_0_2px_var(--d-iris)]",
                          )}
                        >
                          {typed(cell, now, from, 14)}
                          {active && <span className="dm-caret text-(--d-iris)" />}
                        </td>
                      );
                    })}
                  </tr>
                  <tr className="bg-(--d-cloud)">
                    <td className="px-3 py-1.5 font-medium text-(--d-muted) @3xl:py-2">
                      {t("sheet.left")}
                    </td>
                    <td />
                    <td className="px-3 font-semibold text-(--d-success-text)">
                      {now >= at.check && <span className="dm-fade">{LEFT}</span>}
                    </td>
                  </tr>
                </tbody>
              </table>
            </AppWindow>
          </div>
          <div className="absolute bottom-3 right-3 z-10 w-[62%] rounded-[14px] border border-(--d-line) bg-(--d-paper) shadow-[var(--d-shadow)] @3xl:bottom-5 @3xl:right-5 @3xl:w-[50%]">
            <p className="flex h-9 items-center gap-2 border-b border-(--d-line) px-3 text-[12px] font-semibold">
              <Ico name="pen" size={13} className="text-(--d-muted)" />
              <span className="min-w-0 flex-1 truncate">{t("notes.title")}</span>
              <Chip>{t("notes.you")}</Chip>
            </p>
            <div className="hidden px-3 py-2.5 text-[12.5px] leading-[19px] @3xl:block">
              <p>{lines[0]}</p>
              <p>
                {typed(lines[1] ?? "", now, at.find, 9)}
                <span className="dm-caret" />
              </p>
            </div>
          </div>
        </div>
      );
    },
  };
};
