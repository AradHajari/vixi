"use client";
// A terminal step in the thread (devices-live contract §E5): always visible, like a terminal block. Header `device · cwd`,
// `$ command`, the output folded to a few lines (live while the command runs, from tool.progress), exit code + duration,
// Copy and Pin. Used for node_run / terminal / process calls (describeTool category "terminal").
import { createContext, memo, useContext, useId, useState } from "react";
import { formatDuration, terminalOutput, type ToolCall } from "@hermes/client";
import { failureReason } from "../../../lib/chat-ui";
import type { UiApproval } from "../../../lib/chat";
import { useT } from "../../i18n/provider";
import { useRouterOptional } from "../../../platform/router";
import { cx, Spinner } from "../../ui";
import { useFullCall } from "./full-output";
import { useWorkspace } from "../workspace";
import { DefaultDeviceCtx } from "../workspace/context";
import { OsGlyph } from "../live/os-glyph";
import { CopyChip } from "./tool-details";
import { StatusMark, UiGlyph } from "./tool-icons";
import { useNow } from "./tools";
import { useAppOptional } from "../app-root";

/** The node has no folder Vixi may read or write ("no_workspaces" / "path_outside_workspace"): a real "open the exact
 *  Settings panel" action, not just prose telling the person to go find it themselves (owner, 2026-11-25). */
const NO_WORKSPACE = /no folders? (is|are) allowed (for vixi|on this computer)|this computer has no folder settings|outside the allowed workspaces/i;
export function isNoWorkspaceError(text: string): boolean {
  return NO_WORKSPACE.test(text);
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
/** Lines shown while folded. */
const FOLD_LINES = 3;
/** The line Hermes puts in a result for a call a steer kept from starting (the model reads it; the person must not). */
const NOT_STARTED = /^\s*\[Tool call not started:[^\]]*\]\s*$/;

/**
 * Set around a turn whose running command waits for the person's OK (a helper's ask): the card says so (this text)
 * instead of "Running" with a blinking cursor.
 */
export const HeldForOkCtx = createContext<string | null>(null);

export function terminalWhere(call: ToolCall, fallback: { name: string; os: string; all?: { name: string; os: string }[] } | null, cloud: string): { name: string; os: string; cloud: boolean } {
  const j = call.result?.json && typeof call.result.json === "object" ? (call.result.json as Record<string, unknown>) : null;
  const node = str(call.args?.node) ?? str(j?.node);
  if (node) return { name: node, os: fallback?.all?.find((d) => d.name.toLowerCase() === node.toLowerCase())?.os ?? (fallback?.name === node ? fallback.os : ""), cloud: false };
  if (call.name === "node_run") return fallback?.name ? { name: fallback.name, os: fallback.os, cloud: false } : { name: "", os: "", cloud: false };
  return { name: cloud, os: "cloud", cloud: true };
}

/** What an answered approval card folded into this command says (S2): the card's own result words, shorter for Auto. */
function answeredKey(a: Pick<UiApproval, "state" | "scope">): "approved" | "always" | "denied" | "auto" | "session" | null {
  if (a.state === "approved") return a.scope === "session" ? "session" : a.scope === "auto" ? "auto" : "approved";
  return a.state === "always" || a.state === "denied" || a.state === "auto" ? a.state : null;
}

export const TerminalCard = memo(function TerminalCard({ call: shown, answered }: { call: ToolCall; /** the answered approval card folded in here */ answered?: UiApproval }) {
  const ttimer = useT("app.chat.timer");
  const t = useT("app.chat.devices.tools");
  const td = useT("app.chat.details");
  const tdev = useT("app.chat.devices");
  const ttools = useT("app.chat.tools");
  const tappr = useT("app.chat.approval");
  const ws = useWorkspace();
  const router = useRouterOptional();
  const def = useContext(DefaultDeviceCtx);
  const id = useId();
  const [open, setOpen] = useState(false);
  // From history the output may be a preview (chat/full-output.ts): unfolding it reads the whole one, once.
  const app = useAppOptional();
  const full = useFullCall(open ? shown : undefined);
  const call = full.call ?? shown;
  const partial = call.result?.partial;
  const a = call.args ?? {};
  const cmd = str(a.command) ?? str(a.cmd) ?? (call.preview && !/\(…\)$/.test(call.preview) ? call.preview : undefined);
  const out = terminalOutput(call.result);
  const running = call.status === "running";
  const hold = useContext(HeldForOkCtx);
  const held = running && !!hold;
  const now = useNow(running);
  const ms = out?.durationMs ?? (call.startedAt ? (call.endedAt ?? (running ? now : call.startedAt)) - call.startedAt : 0);
  // On an account whose runner is a computer, the agent's own terminal runs on that computer, not in the cloud.
  const onDevice = app?.instance?.runner === "device" && !!def?.name;
  const where = onDevice && call.name === "terminal" && !str(call.args?.node) ? { name: def!.name, os: def!.os, cloud: false } : terminalWhere(call, def, tdev("cloud"));
  // A command the person said no to never ran: Hermes reports it as exit -1 with a "denied"/"blocked" error.
  const errText = String(((call.result?.json ?? null) as { error?: unknown } | null)?.error ?? call.error ?? "");
  // A folded "Deny" card says so too, also when the stored result does not (a reload): the badge, never a check mark.
  const denied = !running && ((!out?.stdout?.trim() && !out?.stderr?.trim() && (out?.exitCode === -1 || /\b(denied|blocked|not approved|declined)\b/i.test(errText))) || answered?.state === "denied");
  const exit = denied ? null : out?.exitCode ?? (call.status === "failed" && !call.stopped ? 1 : null);
  // A steer cut the batch before this call started: the model-facing marker is not output, the card just shows the command.
  const skipped = NOT_STARTED.test(out?.stdout ?? "");
  const text = skipped ? "" : [out?.stdout?.replace(/\n$/, ""), out?.stderr?.replace(/\n$/, "")].filter(Boolean).join("\n");
  const live = running ? call.progress?.message ?? "" : "";
  const lines = text ? text.split("\n").length : 0;
  const foldable = lines > FOLD_LINES || !!partial;
  const why = call.stopped || denied ? null : !out ? failureReason(call) : null;
  const noWorkspace = !running && !!router && (isNoWorkspaceError(errText) || isNoWorkspaceError(why ?? ""));
  const cwd = out?.cwd?.replace(/^\/Users\/[^/]+|^\/home\/[^/]+/, "~");
  // A folded approval: how it was answered, quietly in the header ("✓ Allowed once"); "Denied" already has its badge.
  const ak = answered && !running ? answeredKey(answered) : null;
  const okNote = answered?.state === "timer" && !running ? ttimer("approvedAfter", { seconds: answered.timerAfter ?? 20 })
    : ak && ak !== "denied" ? tappr(`result.${ak}`) : null;
  const copyOf = (o: typeof out) => [cmd ? `$ ${cmd}` : "", skipped ? "" : o?.stdout ?? "", o?.stderr ?? ""].filter(Boolean).join("\n");
  // Copy takes the whole output, also while the card is folded on a preview.
  const copy = () => partial && app ? app.client.toolOutput(partial).then((r) => copyOf(terminalOutput(r)), () => copyOf(out)) : copyOf(out);

  return (
    <div className="term vx-rise" data-testid="terminal-card" data-status={call.status} data-stopped={call.stopped || undefined}>
      <div className="term-head">
        <span className="term-where">
          <OsGlyph os={where.os || "other"} className="size-4 shrink-0 opacity-70" />
          <span><bdi>{where.name || td("yourComputer")}</bdi>{cwd ? <span className="term-muted"> · <bdi dir="ltr">{cwd}</bdi></span> : null}</span>
        </span>
        <span className="term-tools">
          {okNote && <span className="term-ok" data-testid="terminal-approval" data-state={answered!.state} title={okNote}><UiGlyph name="check" strokeWidth={2} /><span>{okNote}</span></span>}
          {held ? <span className="term-badge" data-testid="terminal-held"><span className="sw-dot" data-s="waiting" aria-hidden />{hold}</span>
            : running ? <span className="term-badge"><StatusMark status="running" className="size-3" />{t("running")}</span>
            : call.stopped ? <span className="term-badge">{ttools("stopped")}</span>
            : denied ? <span className="term-badge" data-testid="terminal-denied">{tappr("result.denied")}</span>
            : exit !== null ? <span className="term-badge" data-tone={exit === 0 ? "ok" : "bad"} data-testid="terminal-exit">{td("exit", { code: exit })}</span> : null}
          {ms > 0 && <span className="term-muted tabular-nums">{formatDuration(ms)}</span>}
          <span className="flex items-center">
            <CopyChip text={copy} />
            <button type="button" className="icon-btn icon-btn-sm" aria-label={ttools("pin")} title={ttools("pin")} onClick={() => ws.pinTool(call)}>
              <UiGlyph name="pin" />
            </button>
          </span>
        </span>
      </div>
      {/* Commands and their output read left to right on every page (an RTL page put "$" at the far end). */}
      <div className="term-cmd" dir="ltr"><span className="term-prompt" aria-hidden>$</span><code>{cmd ?? "…"}</code></div>
      {(text || live || (running && !held && !text)) && (
        <div className="term-out" id={id} dir="ltr" data-collapsed={(!open && foldable && !running) || undefined}>
          <pre aria-live={running ? "polite" : "off"}>
            {text && !skipped && <span>{out?.stdout?.replace(/\n$/, "")}</span>}
            {out?.stderr && <span className="term-err">{(out.stdout ? "\n" : "") + out.stderr.replace(/\n$/, "")}</span>}
            {live && <span className="term-muted">{(text ? "\n" : "") + live}</span>}
            {running && !held && <>{text || live ? " " : ""}<span className="term-caret" aria-hidden /></>}
          </pre>
        </div>
      )}
      {!running && !text && why && <p className="term-err px-4 pb-3 text-fs-13">{why}</p>}
      {noWorkspace && (
        <div className="px-4 pb-3">
          <button type="button" className="btn btn-secondary btn-sm" data-testid="open-folder-settings"
            onClick={() => router?.push("/app/settings#this-computer-folders")}>
            {t("openFolderSettings")}
          </button>
        </div>
      )}
      {foldable && !running && (
        <button type="button" className="term-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
          <UiGlyph name="chevron" className={cx("size-3.5", open ? "-rotate-90" : "rotate-90")} strokeWidth={2} />
          {open ? t("hideOutput") : t("showOutput")}
          {full.loading ? <span className="ms-auto inline-flex items-center gap-1.5 vx-fade" role="status" data-testid="full-output-loading"><Spinner className="size-3" />{ttools("output.loading")}</span>
            : full.failed ? <span className="ms-auto vx-fade" role="status" data-testid="full-output-failed">{ttools("output.failed")}</span>
            : !partial ? <span className="ms-auto tabular-nums">{t("outputLines", { count: lines })}</span> : null}
        </button>
      )}
    </div>
  );
});
