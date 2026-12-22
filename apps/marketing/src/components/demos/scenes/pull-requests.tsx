import { Ico } from "../icons";
import { AppWindow, ApprovalCard, Chip, HOLD, sendAt, Sheet } from "../kit";
import { DiffCount, DiffSheet, PullRequestSheet, Rows } from "../surfaces";
import type { SceneScript } from "./types";

const NUMBERS = [233, 231, 236, 234, 235];
const TONES = ["danger", "warn", "warn", "success", "plain"] as const;

export const pullRequests: SceneScript = (root) => {
  const t = root.sub("demos.scenes.pullRequests");
  const start = sendAt(t("prompt"));
  const at = {
    read: start + 600,
    open: start + 2700,
    test: start + 4500,
    approve: start + 6000,
    approved: start + 8000,
    checks: start + 9600,
    merged: start + 10500,
    reply: start + 10700,
    done: start + 12300,
  };
  return {
    pose: "branch",
    title: t("title"),
    duration: at.done + HOLD,
    chat: {
      prompt: t("prompt"),
      agent: { app: "claude", name: "Claude Code" },
      status: [
        [at.read, t("status.read")],
        [at.open, t("status.review")],
        [at.approve, t("status.ask")],
        [at.approved, t("status.wait")],
      ],
      blocks: [
        {
          at: at.read,
          steps: [
            {
              app: "github",
              running: t("steps.0.0"),
              label: t("steps.0.1"),
              at: at.read,
              done: at.open - 200,
            },
            {
              app: "files",
              running: t("steps.1.0"),
              label: t("steps.1.1"),
              at: at.open,
              done: at.test,
            },
            {
              app: "terminal",
              running: t("steps.2.0"),
              label: t("steps.2.1"),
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
                  [t("approval.pullRequest"), "#233 → main"],
                  [t("approval.tests"), t("approval.passed")],
                ],
                allow: t("approval.allow"),
                done: t("approval.done"),
              }}
            />
          ),
        },
        {
          at: at.approved + 300,
          steps: [
            {
              app: "github",
              running: t("steps.3.0"),
              label: t("steps.3.1"),
              at: at.approved + 300,
              done: at.checks,
            },
            {
              app: "github",
              running: t("steps.4.0"),
              label: t("steps.4.1"),
              at: at.checks,
              done: at.merged,
            },
          ],
        },
        { at: at.reply, text: t("reply") },
      ],
      doneAt: at.done,
      doneLabel: t("done"),
    },
    surface: (now) => (
      <div className="relative h-full">
        <AppWindow
          app="github"
          title={
            <>
              acme/shop <span className="font-normal text-(--d-muted)">· {t("list")}</span>
            </>
          }
        >
          <div className="p-2.5 @3xl:p-3">
            <Rows
              t={now}
              rows={NUMBERS.map((number, i) => ({
                key: String(number),
                lead: <Ico name="pr" size={16} className="shrink-0 text-(--d-success-text)" />,
                title: t(`rows.${i}.0`),
                sub: `#${number} · ${t(`rows.${i}.1`)}`,
                chip: { at: at.read + 500 + i * 260, tone: TONES[i]!, text: t(`rows.${i}.2`) },
                litAt: [at.read + 200 + i * 260, at.read + 460 + i * 260],
                pickAt: i === 0 ? at.open - 200 : undefined,
              }))}
            />
          </div>
        </AppWindow>
        {now >= at.open && now < at.approved && (
          <Sheet>
            <DiffSheet
              file="src/checkout/total.ts"
              add={12}
              del={4}
              lines={[
                [" ", "export function total(cart: Cart) {"],
                ["-", "  return cart.subtotal * 1.2;"],
                ["+", "  return addTax(cart.subtotal, cart.region);"],
                [" ", "}"],
              ]}
            />
            <p className="flex items-center gap-1.5 border-t border-(--d-line) px-3 py-2 text-[12px]">
              <Ico name="pen" size={12} className="shrink-0 text-(--d-iris)" />
              <span className="truncate">{t("comment")}</span>
            </p>
          </Sheet>
        )}
        {now >= at.approved && (
          <Sheet>
            <PullRequestSheet
              t={now}
              title={t("rows.0.0")}
              number={233}
              branch="fix/region-tax"
              meta={<DiffCount add={12} del={4} />}
              checksAt={at.checks}
              mergedAt={at.merged}
              chip={<Chip>{t("comments")}</Chip>}
            />
          </Sheet>
        )}
      </div>
    ),
  };
};
