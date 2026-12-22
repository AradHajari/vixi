import { cx } from "../../../ui/cx";
import { AppTile, Ico } from "../icons";
import { AppWindow, ApprovalCard, CheckChip, Chip, HOLD, sendAt, Spinner } from "../kit";
import type { SceneScript } from "./types";

export const handoff: SceneScript = (root) => {
  const t = root.sub("demos.scenes.handoff");
  const start = sendAt(t("prompt"));
  const at = {
    move: start + 500,
    read: start + 2500,
    api: start + 3900,
    test: start + 5700,
    approve: start + 7200,
    approved: start + 9200,
    reply: start + 9600,
    done: start + 11200,
  };
  const taskDone = [0, 0, at.api + 1700, at.approve - 300];
  return {
    pose: "approve",
    title: t("title"),
    duration: at.done + HOLD,
    chat: {
      prompt: t("prompt"),
      agent: { app: "codex", name: "Codex" },
      status: [
        [at.move, t("status.move")],
        [at.read, t("status.read")],
        [at.api, t("status.work")],
        [at.approve, t("status.ask")],
        [at.approved, t("status.open")],
      ],
      blocks: [
        {
          at: at.move,
          steps: [
            {
              app: "claude",
              running: t("steps.0.0"),
              label: t("steps.0.1"),
              at: at.move,
              done: at.read - 200,
            },
            {
              app: "files",
              running: t("steps.1.0"),
              label: t("steps.1.1"),
              at: at.read,
              done: at.api - 200,
            },
            {
              app: "codex",
              running: t("steps.2.0"),
              label: t("steps.2.1"),
              at: at.api,
              done: at.test,
            },
            {
              app: "terminal",
              running: t("steps.3.0"),
              label: t("steps.3.1"),
              at: at.test,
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
                  [t("approval.by"), "Claude Code, Codex"],
                  [t("approval.tests"), t("approval.passed")],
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
      const moved = now >= at.read - 200;
      return (
        <AppWindow app="swap" title={t("panel.title")} sub={t("panel.sub")}>
          <div className="flex h-full flex-col gap-3 p-3 @3xl:gap-4 @3xl:p-5">
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 @3xl:gap-3">
              <div className="rounded-[16px] border border-(--d-line) p-3">
                <p className="flex items-center gap-2 text-[13px] font-semibold">
                  <AppTile app="claude" size={22} />
                  <span className="truncate">Claude Code</span>
                </p>
                <p className="mt-2 flex items-center justify-between gap-2 text-[11.5px] text-(--d-muted)">
                  <span className="truncate">{t("panel.limit")}</span>
                  <span className="tabular-nums">100%</span>
                </p>
                <span className="mt-1 block h-1 rounded-full bg-(--d-warn)" />
              </div>
              <span
                className={cx(
                  "dm-t inline-flex size-8 items-center justify-center rounded-full",
                  moved
                    ? "bg-(--d-success-soft) text-(--d-success-text)"
                    : "bg-(--d-iris-soft) text-(--d-iris-text)",
                )}
              >
                {moved ? (
                  <Ico name="check" size={15} stroke={2.4} />
                ) : (
                  <Ico name="chevron" size={16} stroke={2.2} />
                )}
              </span>
              <div
                className={cx(
                  "dm-t rounded-[16px] border p-3",
                  now >= at.move ? "dm-sel border-transparent" : "border-(--d-line)",
                )}
              >
                <p className="flex items-center gap-2 text-[13px] font-semibold">
                  <AppTile app="codex" size={22} />
                  <span className="truncate">Codex</span>
                </p>
                <p className="mt-2 flex items-center justify-between gap-2 text-[11.5px] text-(--d-muted)">
                  <span className="truncate">{t("panel.limit")}</span>
                  <span className="tabular-nums">12%</span>
                </p>
                <span className="mt-1 block h-1 overflow-hidden rounded-full bg-(--d-line)">
                  <span className="block h-full w-[12%] rounded-full bg-(--d-success)" />
                </span>
              </div>
            </div>
            <div>
              <p className="text-[12px] font-medium text-(--d-muted)">{t("panel.moved")}</p>
              <div className="mt-1.5 flex min-h-[26px] flex-wrap gap-1.5">
                {t.raw<string[]>("panel.items").map(
                  (item, i) =>
                    now >= at.move + 300 + i * 350 && (
                      <Chip key={item} tone="iris" className="dm-pop">
                        {item}
                      </Chip>
                    ),
                )}
              </div>
            </div>
            <ul className="flex flex-col gap-1.5 @3xl:gap-2">
              {t.raw<string[]>("panel.tasks").map((task, i) => {
                const mine = i > 1;
                const done = now >= taskDone[i]!;
                const active = mine && !done && now >= (i === 2 ? at.api : at.test);
                return (
                  <li
                    key={task}
                    className={cx(
                      "dm-t flex items-center gap-2.5 rounded-[14px] border px-3 py-2 text-[13px] @3xl:py-2.5",
                      active ? "border-transparent bg-(--d-iris-soft)" : "border-(--d-line)",
                    )}
                  >
                    <span className="inline-flex size-4 shrink-0 items-center justify-center text-(--d-success-text)">
                      {done ? (
                        <Ico name="check" size={14} stroke={2.6} />
                      ) : active ? (
                        <Spinner size={12} className="text-(--d-iris)" />
                      ) : (
                        <span className="size-2.5 rounded-full border-[1.5px] border-(--d-muted)" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">{task}</span>
                    {(done || active) && (
                      <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] text-(--d-muted)">
                        <AppTile app={mine ? "codex" : "claude"} size={16} />
                        <span className="hidden @3xl:inline">{mine ? "Codex" : "Claude Code"}</span>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
            {now >= at.approved && (
              <CheckChip className="dm-pop self-start">{t("panel.opened")}</CheckChip>
            )}
          </div>
        </AppWindow>
      );
    },
  };
};
