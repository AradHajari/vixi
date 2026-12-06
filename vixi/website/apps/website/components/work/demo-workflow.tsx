"use client";
import type { ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { AppTile, Ico } from "@/components/demos/icons";
import { ActButton, cx } from "@/components/demos/kit";
import { typed, typedEnd } from "@/components/demos/timeline";
import { WorkDemo, StepDot } from "./frame";

type Node = { title: string; sub?: string; dry: string };
type Kind = "trigger" | "step" | "agent" | "human";

/** Kind and glyph of each step, in order (copy: teams.demo.workflow.nodes). */
const KINDS: Array<{ kind: Kind; glyph: ReactNode }> = [
  { kind: "trigger", glyph: <Ico name="clock" size={15} /> },
  { kind: "step", glyph: <Ico name="bolt" size={15} /> },
  { kind: "agent", glyph: <Ico name="sparkle" size={13} /> },
  { kind: "human", glyph: <Ico name="user" size={15} /> },
  { kind: "step", glyph: <AppTile app="slack" size={18} /> },
];

/** (d) A workflow described in one sentence compiles into a graph of steps, then a dry run with a cost estimate. */
export function WorkflowDemo() {
  const tr = useT("teams.demo.workflow");
  const nodes = tr.raw<Node[]>("nodes");
  const prompt = tr("prompt");
  const typedDone = typedEnd(prompt, 300, 46);
  const T = { compile: typedDone + 300, node: (i: number) => typedDone + 900 + i * 420, dryPress: typedDone + 3900, dry: (i: number) => typedDone + 4300 + i * 560, sum: typedDone + 7300 };
  const end = T.sum + 6500;
  return (
    <WorkDemo
      id="workflow" title={tr("title")} summary={tr("summary")} duration={end}
      bar={<><Ico name="branch" size={14} /><span className="truncate text-(--d-ink)">{tr("title")}</span></>}
      bodyClassName="flex h-[660px] flex-col bg-(--d-mist) @3xl:h-[420px]"
    >
      {(t) => {
        const built = t >= T.node(nodes.length - 1);
        const dryOn = t >= T.dryPress;
        const sum = t >= T.sum;
        return (
          <div className="flex h-full flex-col gap-5 p-4 @3xl:p-8">
            <div className="flex min-h-[64px] items-start gap-3 rounded-[18px] border border-(--d-line) bg-(--d-paper) px-4 py-3.5 text-[14.5px] leading-[21px]">
              <Ico name="pen" size={16} className="mt-[3px] shrink-0 text-(--d-muted)" />
              <p>{typed(prompt, t, 300, 46)}{t < typedDone && <span className="dm-caret text-(--d-iris)" />}</p>
            </div>
            <div className="relative flex min-h-0 flex-1 flex-col justify-center">
              {t >= T.compile && t < T.node(0) && <p className="dm-shimmer absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-[13px]">{tr("compiling")}</p>}
              <ol className="flex flex-col gap-3 @3xl:flex-row @3xl:items-stretch @3xl:gap-4">
                {nodes.map((n, i) => {
                  const on = t >= T.node(i);
                  const dryDone = t >= T.dry(i) + 400;
                  const k = KINDS[i] ?? KINDS[1];
                  return (
                    <li key={i} className={cx("relative flex @3xl:min-w-0 @3xl:flex-1", !on && "invisible")}>
                      {i > 0 && (
                        <span aria-hidden className="absolute -top-3 start-[27px] h-3 w-px bg-(--d-ink)/25 @3xl:-start-4 @3xl:top-1/2 @3xl:h-px @3xl:w-4" />
                      )}
                      <div className={cx("dm-pop flex min-w-0 flex-1 items-center gap-3 rounded-[16px] border bg-(--d-paper) p-3 @3xl:h-full @3xl:flex-col @3xl:items-start @3xl:gap-2",
                        k.kind === "human" ? "border-[color-mix(in_oklab,var(--d-iris)_35%,var(--d-line))]" : "border-(--d-line)")}>
                        <span className={cx("inline-flex size-8 shrink-0 items-center justify-center rounded-[10px]", k.kind === "agent" ? "bg-(--d-ink) text-(--d-paper)" : k.kind === "human" ? "bg-(--d-iris-soft) text-(--d-iris-text)" : "bg-(--d-mist) text-(--d-ink)")}>{k.glyph}</span>
                        <div className="min-w-0 flex-1">
                          <p className="text-[10.5px] font-semibold uppercase tracking-wide text-(--d-muted)">{tr(`kinds.${k.kind}`)}</p>
                          <p className="text-[13.5px] font-semibold leading-tight">{n.title}</p>
                          {n.sub && <p className="truncate text-[12px] text-(--d-muted)">{n.sub}</p>}
                        </div>
                        <span className={cx("inline-flex h-6 shrink-0 items-center gap-1.5 px-1 text-[11.5px] font-medium dm-t @3xl:mt-auto",
                          t >= T.dry(i) ? "opacity-100" : "opacity-0",
                          dryDone ? "text-(--d-success-text)" : "text-(--d-ink)")}>
                          <StepDot done={dryDone} />{n.dry}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
            <div className={cx("flex shrink-0 flex-wrap items-center gap-x-4 gap-y-3 rounded-[18px] border border-(--d-line) bg-(--d-paper) px-4 py-3 dm-t", built ? "opacity-100" : "opacity-0")}>
              <div className="min-w-0 flex-1">
                <p className={cx("flex items-center gap-1.5 text-[13px] font-medium", sum ? "text-(--d-success-text)" : "text-(--d-muted)")}>
                  {sum ? <><Ico name="check" size={14} stroke={2.4} />{tr("dryDone")}</> : dryOn ? <span className="dm-shimmer">{tr("dryRunning")}</span> : tr("dryRun")}
                </p>
                <p className="mt-0.5 text-[12.5px] text-(--d-muted)"><span className="font-semibold text-(--d-ink)">{tr("cost")}</span> · {tr("costNote")}</p>
              </div>
              <div className="dm-stack">
                <span className={cx("inline-flex", dryOn && "is-gone")}><ActButton t={t} at={T.dryPress} tone="two">{tr("dryRun")}</ActButton></span>
                <span className={cx("inline-flex", !sum && "is-off")}><ActButton t={t} tone="ink">{tr("turnOn")}</ActButton></span>
              </div>
            </div>
          </div>
        );
      }}
    </WorkDemo>
  );
}
