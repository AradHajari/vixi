"use client";
// The API-key step of a coding-agent card: the key goes to this computer's Keychain (desktop app), the web says where to do it.
import { useState, type FormEvent } from "react";
import { errorMessage } from "../../../lib/hermes";
import { useT } from "../../i18n/provider";
import { Spinner } from "../../ui";
import { openDesktopApp } from "../connect-computer";
import { AGENT_NAME, type AgentInfo, type AgentsApi } from "./types";

/** No node here (web): keys are saved on the computer, so the next action is to open the desktop app. */
function KeyOnComputer({ agent, onCancel }: { agent: AgentInfo; onCancel: () => void }) {
  const t = useT("app.settings.agents");
  const [missing, setMissing] = useState(false);
  return (
    <div className="mt-3 grid gap-2" data-testid={`agent-keydesktop-${agent.id}`}>
      <p className="text-fs-13" role="status">{t("key.desktopOnly", { agent: AGENT_NAME[agent.id] })}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary btn-sm" data-testid={`agent-opendesktop-${agent.id}`} onClick={() => void openDesktopApp("tavix://settings").then((ok) => setMissing(!ok))}>{t("key.openDesktop")}</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>{t("cancel")}</button>
      </div>
      {missing && <p className="text-fs-12 text-muted" role="status">{t("key.noDesktop")} <a className="link" href="/downloads" target="_blank" rel="noopener noreferrer">{t("key.download")}</a></p>}
    </div>
  );
}

export function KeyForm({ agent, api, onDone, onCancel }: { agent: AgentInfo; api: AgentsApi; onDone: () => Promise<void>; onCancel: () => void }) {
  const t = useT("app.settings.agents");
  const [step, setStep] = useState<"saving" | "verifying">("saving");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!key.trim()) return;
    setBusy(true); setErr(null);
    try {
      setStep("saving");
      await api.setKey(agent.id, key.trim());
      setStep("verifying");
      const r = await api.check(agent.id);
      if (!r.ok) { await api.clearKey(agent.id).catch(() => undefined); setErr(r.message || t("key.bad")); return; }
      setKey("");
      await onDone();
    } catch (x) { setErr(errorMessage(x) || t("key.bad")); } finally { setBusy(false); }
  }
  const id = `agent-key-${agent.id}`;
  if (!api.keysHere) return <KeyOnComputer agent={agent} onCancel={onCancel} />;
  return (
    <form onSubmit={(e) => void submit(e)} className="mt-3 grid gap-2" data-testid={`agent-keyform-${agent.id}`}>
      <label htmlFor={id} className="label">{t("key.label")}</label>
      <div className="flex gap-2 max-[479px]:flex-col">
        <input id={id} className="input min-w-0 flex-1" type="password" autoComplete="off" spellCheck={false} placeholder={t("key.placeholder")} value={key} onChange={(e) => setKey(e.target.value)} aria-invalid={err ? true : undefined} disabled={busy} />
        <button type="submit" className="btn btn-primary" disabled={busy || !key.trim()} data-testid={`agent-key-save-${agent.id}`}>{busy && <Spinner />}{busy ? t(step === "verifying" ? "key.verifying" : "key.saving") : t("key.save")}</button>
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>{t("cancel")}</button>
      </div>
      {err ? <p className="field-error" role="alert" data-testid={`agent-key-error-${agent.id}`}>{err}</p> : <p className="text-fs-12 text-muted">{t("key.hint", { agent: AGENT_NAME[agent.id] })}</p>}
    </form>
  );
}

