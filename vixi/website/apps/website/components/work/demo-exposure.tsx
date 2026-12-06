"use client";
import type { CSSProperties } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { AppTile, Ico } from "@/components/demos/icons";
import { ActButton, cx } from "@/components/demos/kit";
import { prog } from "@/components/demos/timeline";
import { WorkDemo } from "./frame";

type Item = { title: string; sub: string; fix: string };

const T = { scan: 400, scanEnd: 3200, item: (i: number) => 3400 + i * 320, press: 6300, fix: (i: number) => 6600 + i * 480, end: 15000 };
const SEVERE = [false, true, true, false];

/** (f) The Exposure report: a scan finds overshared files and channels, and one click fixes them all. */
export function ExposureDemo() {
  const tr = useT("teams.demo.exposure");
  const items = tr.raw<Item[]>("items");
  const allFixed = T.fix(items.length - 1) + 300;
  return (
    <WorkDemo
      id="exposure" title={tr("title")} summary={tr("summary")} duration={T.end}
      bar={<><Ico name="shield" size={14} /><span className="truncate text-(--d-ink)">{tr("header")}</span></>}
      bodyClassName="bg-(--d-paper)"
    >
      {(t) => {
        const scanning = t < T.scanEnd;
        const fixedN = items.filter((_, i) => t >= T.fix(i)).length;
        const open = items.length - fixedN;
        const done = t >= allFixed;
        return (
          <div className="flex flex-col p-4 @3xl:p-7">
            <div className="flex min-h-[44px] items-center gap-4">
              <div className="flex -space-x-1.5 rtl:space-x-reverse" aria-hidden>
                <AppTile app="drive" size={30} className="bg-(--d-paper)" />
                <AppTile app="slack" size={30} className="bg-(--d-paper)" />
              </div>
              <div className="min-w-0 flex-1">
                {scanning ? (
                  <>
                    <p className="dm-shimmer truncate text-[13.5px]">{tr("scanning")}</p>
                    <span className="relative mt-2 block h-1 overflow-hidden rounded-full bg-(--d-line)">
                      <span className="wk-bar absolute inset-0 rounded-full bg-(--d-ink)" style={{ "--p": prog(t, T.scan, T.scanEnd) } as CSSProperties} />
                    </span>
                  </>
                ) : (
                  <p className={cx("dm-fade text-[15px] font-semibold", done && "text-(--d-success-text)")}>
                    {done ? <span className="inline-flex items-center gap-1.5"><Ico name="check" size={16} stroke={2.4} />{tr("fixedAll")}</span> : tr("found")}
                  </p>
                )}
              </div>
              {!scanning && (
                <span className="font-display text-[34px] font-semibold leading-none tracking-[-0.04em] tabular-nums">{open}</span>
              )}
            </div>
            <ul className="mt-5 divide-y divide-(--d-line) border-y border-(--d-line)">
              {items.map((it, i) => {
                const on = t >= T.item(i);
                const fixed = t >= T.fix(i);
                return (
                  <li key={it.title} className={cx("flex items-center gap-3 py-3 dm-t", on ? "opacity-100" : "opacity-0")}>
                    <span className={cx("size-2 shrink-0 rounded-full dm-t", fixed ? "bg-(--d-success)" : SEVERE[i] ? "bg-(--d-danger)" : "bg-(--d-warn)")} />
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className={cx("truncate text-[13.5px] font-medium", fixed && "wk-fixed")}>{it.title}</p>
                      <p className={cx("mt-0.5 truncate text-[12px]", fixed ? "text-(--d-success-text)" : "text-(--d-muted)")}>{fixed ? it.fix : it.sub}</p>
                    </div>
                    <span className={cx("inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium dm-t", fixed ? "bg-(--d-success-soft) text-(--d-success-text)" : "bg-(--d-mist) text-(--d-muted)")}>
                      {fixed && <Ico name="check" size={11} stroke={2.6} />}{fixed ? tr("fixed") : tr("fix")}
                    </span>
                  </li>
                );
              })}
            </ul>
            <div className={cx("mt-4 flex justify-end dm-t", t >= T.item(items.length - 1) ? "opacity-100" : "opacity-0")}>
              <div className="dm-stack">
                <span className={cx("inline-flex", t >= T.press && "is-gone")}><ActButton t={t} at={T.press} tone="ink">{tr("fixAll", { count: items.length })}</ActButton></span>
                <span className={cx("inline-flex h-8 items-center text-[12.5px] text-(--d-muted)", t < T.press && "is-off")}>{null}</span>
              </div>
            </div>
          </div>
        );
      }}
    </WorkDemo>
  );
}
