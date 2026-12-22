import { AppTile } from "../icons";
import { AppWindow, ApprovalCard, CheckChip, HOLD, sendAt } from "../kit";
import { DiffCount, DiffLines, MemoryList } from "../surfaces";
import type { SceneScript } from "./types";

export const memory: SceneScript = (root) => {
  const t = root.sub("demos.scenes.memory");
  const start = sendAt(t("prompt"));
  const at = {
    recall: start + 600,
    install: start + 2400,
    build: start + 3700,
    test: start + 5400,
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
        [at.install, t("status.work")],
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
              done: at.install - 200,
            },
            {
              app: "terminal",
              running: t("steps.1.0"),
              label: t("steps.1.1"),
              at: at.install,
              done: at.build,
            },
            {
              app: "files",
              running: t("steps.2.0"),
              label: t("steps.2.1"),
              at: at.build,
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
                  [t("approval.change"), <DiffCount key="diff" add={34} del={3} />],
                  [t("approval.reviewer"), "Maya"],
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
              icon: "terminal",
              label: t("items.0.0"),
              value: t("items.0.1"),
              usedAt: at.recall + 300,
            },
            { icon: "pr", label: t("items.1.0"), value: t("items.1.1"), usedAt: at.recall + 700 },
            {
              icon: "user",
              label: t("items.2.0"),
              value: t("items.2.1"),
              usedAt: at.recall + 1100,
            },
            { icon: "calendar", label: t("items.3.0"), value: t("items.3.1"), savedAt: at.saved },
          ]}
        />
        <AppWindow
          app="files"
          title="DatePicker.tsx"
          sub={now >= at.build ? <DiffCount add={34} del={3} /> : t("file.empty")}
          right={
            now >= at.approve - 300 && <CheckChip className="dm-pop">{t("file.tests")}</CheckChip>
          }
        >
          <div className="flex h-full flex-col gap-2 overflow-hidden py-2">
            {now >= at.install && (
              <p className="dm-fade mx-3 flex items-center gap-2 rounded-[10px] bg-(--d-mist) px-3 py-2 font-mono text-[11px] @3xl:text-[12px]">
                <AppTile app="terminal" size={18} />
                pnpm add react-day-picker
              </p>
            )}
            {now >= at.build && (
              <div className="dm-fade">
                <DiffLines
                  lines={[
                    ["+", 'import { DayPicker } from "react-day-picker";'],
                    [" ", ""],
                    [" ", "export function DeliveryDate({ value }) {"],
                    ["-", '  return <input type="text" />;'],
                    ["+", "  return ("],
                    ["+", '    <DayPicker mode="single"'],
                    ["+", "      weekStartsOn={1}"],
                    ["+", "      selected={value} />"],
                    ["+", "  );"],
                    [" ", "}"],
                  ]}
                />
              </div>
            )}
          </div>
        </AppWindow>
      </div>
    ),
  };
};
