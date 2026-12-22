import { cx } from "../../../ui/cx";
import { Ico } from "../icons";
import { ApprovalCard, HOLD, pressState, sendAt } from "../kit";
import { BrowserWindow, FileTile, Landed } from "../surfaces";
import type { SceneScript } from "./types";

const BARS = [42, 56, 49, 68, 61, 74, 70, 88, 81, 93, 100];

/** The agent's own pointer inside the page. Yours stays where you left it. */
function AgentPointer({ x, y, name }: { x: string; y: string; name: string }) {
  return (
    <span
      className="pointer-events-none absolute z-10 flex items-start transition-[left,top] duration-700 ease-(--d-ease)"
      style={{ left: x, top: y }}
    >
      <svg viewBox="0 0 16 16" className="size-[18px] text-(--d-iris)" aria-hidden>
        <path d="M2 1.5 13.5 7 8.6 8.8 6.6 13.8z" fill="currentColor" stroke="var(--d-paper)" />
      </svg>
      <span className="mt-3 rounded-full bg-(--d-iris) px-2 py-0.5 text-[10.5px] font-medium text-(--d-on-ink)">
        {name}
      </span>
    </span>
  );
}

export const chrome: SceneScript = (root) => {
  const t = root.sub("demos.scenes.chrome");
  const start = sendAt(t("prompt"));
  const at = {
    open: start + 600,
    month: start + 2300,
    picked: start + 3500,
    approve: start + 4800,
    approved: start + 6800,
    file: start + 7800,
    reply: start + 8200,
    done: start + 10000,
  };
  const range = (now: number) => t(now >= at.picked ? "page.november" : "page.today");
  return {
    pose: "read",
    title: t("title"),
    duration: at.done + HOLD,
    chat: {
      prompt: t("prompt"),
      agent: { app: "claude", name: "Claude Code" },
      status: [
        [at.open, t("status.open")],
        [at.month, t("status.pick")],
        [at.approve, t("status.ask")],
        [at.approved, t("status.download")],
      ],
      blocks: [
        {
          at: at.open,
          steps: [
            {
              app: "chrome",
              running: t("steps.0.0"),
              label: t("steps.0.1"),
              at: at.open,
              done: at.month - 200,
            },
            {
              app: "chrome",
              running: t("steps.1.0"),
              label: t("steps.1.1"),
              at: at.month,
              done: at.picked + 300,
            },
            {
              app: "files",
              running: t("steps.2.0"),
              label: t("steps.2.1"),
              at: at.picked + 300,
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
                  [t("approval.file"), "sales-november.csv"],
                  [t("approval.folder"), "~/Reports"],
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
    surface: (now) => (
      <BrowserWindow url="dashboard.acme.shop/sales" agent="Claude Code" done={now >= at.file}>
        <div className="flex h-full flex-col p-4 @3xl:p-6">
          <div className="flex items-center justify-between gap-3">
            <p className="text-[16px] font-semibold tracking-[-0.01em] @3xl:text-[19px]">
              {t("page.title")}
            </p>
            <div className="flex items-center gap-2 text-[12px] font-medium">
              <span
                className={cx(
                  "dm-t inline-flex h-8 items-center gap-1.5 rounded-full border px-3",
                  now >= at.month && now < at.picked
                    ? "border-transparent bg-(--d-iris-soft) text-(--d-iris-text)"
                    : "border-(--d-line)",
                )}
              >
                <Ico name="calendar" size={12} />
                {range(now)}
              </span>
              <span
                className={cx("dm-btn dm-btn-ink h-8 px-3", pressState(now, at.approved + 500))}
              >
                {t("page.export")}
              </span>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2 @3xl:mt-5 @3xl:gap-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="rounded-[14px] border border-(--d-line) p-2.5 @3xl:p-3">
                <p className="truncate text-[11px] text-(--d-muted) @3xl:text-[12px]">
                  {t(`page.stats.${i}.0`)}
                </p>
                <p
                  key={range(now)}
                  className="dm-fade mt-0.5 text-[16px] font-semibold tabular-nums tracking-[-0.02em] @3xl:text-[21px]"
                >
                  {t(`page.stats.${i}.${now >= at.picked ? 2 : 1}`)}
                </p>
              </div>
            ))}
          </div>
          <div className="mt-3 flex min-h-0 flex-1 items-end gap-[5px] rounded-[14px] border border-(--d-line) p-3 @3xl:mt-4 @3xl:gap-2 @3xl:p-4">
            {BARS.map((height, i) => (
              <span
                key={height}
                className="dm-t-slow flex-1 rounded-t-[5px] bg-[color-mix(in_oklab,var(--d-iris)_55%,transparent)]"
                style={{
                  height: `${now >= at.picked ? height : 24 + ((i * 17) % 40)}%`,
                  transitionDelay: `${i * 25}ms`,
                }}
              />
            ))}
          </div>
        </div>
        {now >= at.open + 500 && now < at.file && (
          <AgentPointer
            name="Claude Code"
            x={now >= at.approved - 200 ? "82%" : now >= at.month - 500 ? "62%" : "38%"}
            y={now >= at.month - 500 ? "44px" : "46%"}
          />
        )}
        {now >= at.file && (
          <div className="absolute inset-x-3 bottom-3">
            <Landed
              icon={<FileTile kind="CSV" />}
              title="sales-november.csv"
              sub={t("page.saved")}
            />
          </div>
        )}
      </BrowserWindow>
    ),
  };
};
