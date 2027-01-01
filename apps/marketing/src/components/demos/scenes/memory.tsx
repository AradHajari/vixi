import { cx } from "../../../ui/cx";
import { Ico } from "../icons";
import { AppWindow, ApprovalCard, CheckChip, HOLD, sendAt } from "../kit";
import { MemoryList } from "../surfaces";
import type { SceneScript } from "./types";

export const memory: SceneScript = (root) => {
  const t = root.sub("demos.scenes.memory");
  const start = sendAt(t("prompt"));
  const at = {
    recall: start + 600,
    find: start + 2400,
    check: start + 3800,
    write: start + 5100,
    approve: start + 6900,
    approved: start + 8900,
    saved: start + 9400,
    reply: start + 9800,
    done: start + 11400,
  };
  return {
    pose: "memory",
    title: t("title"),
    duration: at.done + HOLD,
    chat: {
      prompt: t("prompt"),
      agent: { app: "codex", name: "Codex" },
      status: [
        [at.recall, t("status.recall")],
        [at.find, t("status.work")],
        [at.approve, t("status.ask")],
        [at.approved, t("status.open")],
      ],
      blocks: [
        {
          at: at.recall,
          steps: [
            {
              app: "memory",
              running: t("steps.0.0"),
              label: t("steps.0.1"),
              at: at.recall,
              done: at.find - 200,
            },
            {
              app: "chrome",
              running: t("steps.1.0"),
              label: t("steps.1.1"),
              at: at.find,
              done: at.check,
            },
            {
              app: "files",
              running: t("steps.2.0"),
              label: t("steps.2.1"),
              at: at.check,
              done: at.write,
            },
            {
              app: "files",
              running: t("steps.3.0"),
              label: t("steps.3.1"),
              at: at.write,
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
                  [t("approval.change"), t("approval.changeValue")],
                  [t("approval.list"), t("approval.listValue")],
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
      <div className="dm-split grid h-full grid-rows-[minmax(0,1.05fr)_minmax(0,0.95fr)] @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] @3xl:grid-rows-1">
        <MemoryList
          t={now}
          items={[
            {
              icon: "heart",
              label: t("items.0.0"),
              value: t("items.0.1"),
              usedAt: at.recall + 300,
            },
            {
              icon: "clock",
              label: t("items.1.0"),
              value: t("items.1.1"),
              usedAt: at.recall + 700,
            },
            {
              icon: "user",
              label: t("items.2.0"),
              value: t("items.2.1"),
              usedAt: at.recall + 1100,
            },
            { icon: "user", label: t("items.3.0"), value: t("items.3.1"), savedAt: at.saved },
          ]}
        />
        <AppWindow
          app="files"
          title={now >= at.write ? t("file.title") : t("file.empty")}
          right={
            now >= at.approve - 300 && <CheckChip className="dm-pop">{t("file.tests")}</CheckChip>
          }
        >
          {now >= at.write && (
            <div className="dm-fade flex h-full flex-col gap-1.5 overflow-hidden px-3 py-2.5 @3xl:gap-2 @3xl:px-5 @3xl:py-5">
              <p className="hidden text-[19px] font-semibold tracking-[-0.01em] @3xl:block">
                {t("file.title")}
              </p>
              <p className="text-[11.5px] text-(--d-muted) @3xl:mb-2 @3xl:text-[12.5px]">
                {t("file.meta")}
              </p>
              {t.raw<string[]>("file.lines").map((line, i) => (
                <p
                  key={line}
                  className={cx(
                    "dm-t flex items-center gap-2.5 text-[12px] leading-tight @3xl:text-[13.5px]",
                    now >= at.write + 200 + i * 220 ? "opacity-100" : "opacity-0",
                  )}
                >
                  <span
                    className={cx(
                      "dm-t inline-flex size-4 shrink-0 items-center justify-center rounded-full @3xl:size-[18px]",
                      now >= at.approved + i * 90
                        ? "bg-(--d-success-soft) text-(--d-success-text)"
                        : "bg-(--d-mist)",
                    )}
                  >
                    {now >= at.approved + i * 90 && <Ico name="check" size={11} stroke={2.6} />}
                  </span>
                  {line}
                </p>
              ))}
            </div>
          )}
        </AppWindow>
      </div>
    ),
  };
};
