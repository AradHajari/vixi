"use client";
// Tool panel: one pinned tool call, live from this chat's feed when it's here, else the snapshot taken when pinned.
import { useMemo } from "react";
import { useT } from "../../i18n/provider";
import { isBrowserTool } from "@hermes/client";
import { useLocale } from "../../i18n/provider";
import { BrowserSnapshot } from "./browser";
import { useWorkspace } from "./context";
import { CopyButton, StatusMark, ToolDetail, callDuration, callJson, useCallLabel, elementLabels } from "./details";
import { Glyph } from "./glyphs";
import { findCall } from "./model";
import { useFullCall } from "../chat/full-output";
import type { PanelSpec } from "./types";

export function ToolPanel({ panel }: { panel: PanelSpec }) {
  const t = useT("app.workspace.tool");
  const td = useT("app.workspace.details");
  const tt = useT("app.chat.tools");
  const locale = useLocale();
  const w = useWorkspace();
  const live = findCall(w.feed.messages, panel.toolCallId);
  // A step from history holds a preview of its output: the panel shows (and copies) the whole one (chat/full-output.ts).
  const call = useFullCall(live ?? panel.snapshot).call;
  const turnCalls = useMemo(() => w.feed.messages.find((m) => m.tools.some((c) => c.id === panel.toolCallId))?.tools, [w.feed.messages, panel.toolCallId]);
  const d = useCallLabel(call, call && turnCalls ? elementLabels(turnCalls).get(call.id) : undefined);
  if (!call || !d) {
    return <div className="vx-fade flex h-full items-center justify-center px-8 text-center text-fs-14 text-muted">{t("gone")}</div>;
  }
  const dur = callDuration(call);
  const browser = isBrowserTool(call.name);
  const when = call.startedAt ? new Date(call.startedAt).toLocaleString(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null;
  return (
    <div className="vx-rise space-y-4 p-4 pt-1">
      <header className="flex items-center gap-3">
        <span className="tile"><Glyph name={d.icon} size={18} /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-fs-14 font-medium">{d.label}{d.target && <span className="font-normal text-muted"> {d.target}</span>}</p>
          <p className="flex items-center gap-1.5 text-fs-12 text-muted">
            <StatusMark status={call.status} stopped={call.stopped} size={12} />
            {[call.status === "running" ? t("running") : call.status === "failed" ? (call.stopped ? tt("stopped") : t("failed")) : t("done"), dur, when, !live ? t("savedCopy") : null].filter(Boolean).join(" · ")}
          </p>
        </div>
      </header>
      {browser ? <BrowserSnapshot call={call} turnCalls={live ? turnCalls : undefined} /> : <ToolDetail call={call} turnCalls={turnCalls} />}
      {browser && call.result && <ToolDetail call={call} />}
      <div className="-ms-1 flex flex-wrap items-center gap-1">
        {browser && live && <button type="button" className="btn btn-ghost btn-sm" onClick={() => w.focusCall(call.id)}><Glyph name="web" size={14} />{td("openInBrowser")}</button>}
        <CopyButton text={() => callJson(call)} label={td("copyDetails")} />
      </div>
    </div>
  );
}
