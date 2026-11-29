"use client";
// The line under a coding agent that is being signed in: what is happening, the link to copy when the browser did not open,
// a plain reason with Try again when it failed, and the Terminal fallback for tools that only sign in there.
import { useState } from "react";
import { useT } from "../../i18n/provider";
import { getHost } from "../../../platform/host";
import { Spinner } from "../../ui";
import type { SignInPhase } from "./types";

export function SignInNote({ agent, phase, onRetry, onTerminal }: { agent: string; phase: SignInPhase; onRetry: () => void; onTerminal?: () => void }) {
  const t = useT("app.code.home.signin");
  const [copied, setCopied] = useState(false);
  const copy = async (url: string) => {
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* no clipboard: the link is still openable */ }
  };
  if (phase.kind === "starting") return <p className="ph-signin" role="status" data-testid="signin-starting"><Spinner className="size-3" />{t("starting", { agent })}</p>;
  if (phase.kind === "waiting") {
    return (
      <div className="ph-signin" role="status" data-testid="signin-waiting">
        <span>{phase.method === "terminal" ? t("terminalWaiting") : t("waiting")}</span>
        {phase.url && (
          <span className="ph-signin-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void getHost().openExternal(phase.url!)}>{t("openLink")}</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy(phase.url!)}>{copied ? t("copied") : t("copyLink")}</button>
          </span>
        )}
      </div>
    );
  }
  return (
    <div className="ph-signin ph-signin-failed" role="alert" data-testid="signin-failed">
      <span>{phase.timedOut ? t("timeout", { agent }) : t("failed", { agent, reason: phase.reason })}</span>
      <span className="ph-signin-actions">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>{t("tryAgain")}</button>
        {onTerminal && phase.command && <button type="button" className="btn btn-ghost btn-sm" onClick={onTerminal}>{t("terminal", { command: phase.command })}</button>}
      </span>
    </div>
  );
}
