import type { ReactNode } from "react";

import { cx } from "../../../ui/cx";
import { DevicesStage, PhoneApproval, PhoneResult, PhoneThread, TRIP } from "../devices-stage";
import { ApprovalCard, bubbleAt, HOLD, sendAt } from "../kit";
import type { SceneScript } from "./types";

export const devices: SceneScript = (root) => {
  const t = root.sub("demos.scenes.devices");
  const prompt = t("prompt");
  const start = sendAt(prompt);
  const at = {
    sent: bubbleAt(prompt),
    reach: start + 700,
    test: start + 1900,
    build: start + 4000,
    ask: start + 5600,
    approve: start + 6900,
    approved: start + 9000,
    publish: start + 9600,
    published: start + 11300,
    reply: start + 12800,
    done: start + 14200,
  };
  const log: Array<[number, string, ReactNode?]> = [
    [at.test, "command", "pnpm test"],
    [at.test + 700, "plain", "checkout  48 tests"],
    [at.test + 1100, "plain", "account  124 tests"],
    [at.test + 1500, "plain", "orders  140 tests"],
    [at.build - 200, "ok", "✓ 312 passed"],
    [at.build, "command", "pnpm build"],
    [at.ask - 200, "ok", "✓ shop 2.4.0"],
    [at.publish, "command", "gh release create v2.4.0"],
    [at.published, "ok", `✓ ${t("log.published")}`],
  ];
  return {
    pose: "devices",
    title: t("title"),
    duration: at.done + HOLD,
    chat: {
      prompt,
      agent: { app: "claude", name: "Claude Code" },
      voice: true,
      status: [
        [at.reach, t("status.reach")],
        [at.test, t("status.test")],
        [at.build, t("status.build")],
        [at.ask, t("status.ask")],
        [at.approved, t("status.publish")],
      ],
      blocks: [
        {
          at: at.reach,
          steps: [
            {
              app: "computer",
              running: t("steps.0.0"),
              label: t("steps.0.1"),
              at: at.reach,
              done: at.test,
            },
            {
              app: "terminal",
              running: t("steps.1.0"),
              label: t("steps.1.1"),
              at: at.test,
              done: at.build - 200,
            },
            {
              app: "files",
              running: t("steps.2.0"),
              label: t("steps.2.1"),
              at: at.build,
              done: at.ask - 200,
            },
          ],
        },
        {
          at: at.ask,
          node: (now) => (
            <ApprovalCard
              t={now}
              approveAt={at.approved + 300}
              copy={{
                kind: t("approval.kind"),
                title: t("approval.title"),
                rows: [
                  [t("approval.tests"), t("approval.passed")],
                  [t("approval.version"), "2.4.0"],
                ],
                allow: t("approval.allow"),
                done: t("approval.done"),
              }}
            />
          ),
        },
        {
          at: at.publish,
          steps: [
            {
              app: "github",
              running: t("steps.3.0"),
              label: t("steps.3.1"),
              at: at.publish,
              done: at.published,
            },
          ],
        },
        { at: at.reply, text: t("reply") },
      ],
      doneAt: at.done,
      doneLabel: t("done"),
    },
    surface: (now) => (
      <DevicesStage
        t={now}
        trips={[
          { from: "phone", at: at.sent, icon: "mic", label: t("trips.request") },
          { from: "computer", at: at.ask, icon: "bell", label: t("trips.ask") },
          { from: "phone", at: at.approved, icon: "check", label: t("trips.approved") },
          { from: "computer", at: at.published, icon: "tag", label: t("trips.published") },
        ]}
        phone={
          <PhoneThread
            t={now}
            prompt={prompt}
            status={[
              [start, at.ask + TRIP, t("phone.working")],
              [at.approved + 400, at.published + TRIP, t("phone.publishing")],
            ]}
            cards={[
              [
                at.ask + TRIP,
                <PhoneApproval
                  key="ask"
                  t={now}
                  pressAt={at.approved}
                  title={t("approval.title")}
                  allow={t("approval.allow")}
                  done={t("phone.approved")}
                />,
              ],
              [
                at.published + TRIP,
                <PhoneResult
                  key="result"
                  title="shop 2.4.0"
                  sub={t("approval.passed")}
                  done={t("phone.published")}
                />,
              ],
            ]}
          />
        }
        computer={
          <div className="dm-term flex h-full flex-col">
            <p className="flex h-7 shrink-0 items-center gap-1 border-b border-(--d-term-line) px-2.5 text-[10px] text-white/55">
              {[0, 1, 2].map((i) => (
                <span key={i} className="size-[7px] rounded-full bg-white/20" />
              ))}
              <span className="ms-1.5">Claude Code · ~/shop</span>
            </p>
            <div className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden px-3 pb-2.5 font-mono text-[10px] leading-[15.5px]">
              {log.map(
                ([from, tone, text]) =>
                  now >= from && (
                    <p
                      key={from}
                      className={cx(
                        "dm-fade truncate",
                        tone === "ok"
                          ? "text-[#5fe3b0]"
                          : tone === "plain"
                            ? "text-white/55"
                            : "text-white/90",
                      )}
                    >
                      {tone === "command" && <span className="text-[#8b7cff]">$ </span>}
                      {text}
                    </p>
                  ),
              )}
            </div>
          </div>
        }
      />
    ),
  };
};
