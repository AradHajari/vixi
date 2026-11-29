"use client";
/** Settings → Server, for the owner of a self-hosted server: who can join, AI providers, people. Keys are write-only. */
import type { LlmProviderStatus, SelfHostedSettings, SelfHostedUser } from "@hermes/protocol";
import type { HermesClient } from "@hermes/client";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { isSelfHosted } from "../../lib/edition";
import { errorMessage } from "../../lib/hermes";
import { llmInput, LLM_PROVIDERS, providerName, usesUrl, type LlmDraft } from "../../lib/llm-providers";
import { useT } from "../i18n/provider";
import { JoinMode } from "../join-mode";
import { LlmFields } from "../llm-fields";
import { ErrorBox, Modal, Skeleton, Spinner } from "../ui";
import "../auth.css";
import { useApp } from "./app-root";
import { Row, Rows, Section } from "./pages-ui";

export type OwnerSettings = { state: "none" } | { state: "error"; message: string } | { state: "ready"; settings: SelfHostedSettings };

/** The server's settings when this person owns it. Members (403) and Vixi Cloud never see the section. */
export function useOwnerSettings(client: HermesClient) {
  const [value, setValue] = useState<OwnerSettings>({ state: "none" });
  const load = useCallback(async () => {
    if (!isSelfHosted()) return;
    try { setValue({ state: "ready", settings: await client.selfHostedSettings() }); }
    catch (e) {
      const status = (e as { status?: number }).status;
      setValue(status === 401 || status === 403 || status === 404 ? { state: "none" } : { state: "error", message: errorMessage(e) });
    }
  }, [client]);
  useEffect(() => { void load(); }, [load]);
  const set = useCallback((settings: SelfHostedSettings) => setValue({ state: "ready", settings }), []);
  return { value, load, set };
}

export function ServerSettings({ owner }: { owner: ReturnType<typeof useOwnerSettings> }) {
  const t = useT("app.selfHosted.settings");
  const join = useT("app.selfHosted.join");
  const { client, toast } = useApp();
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<LlmProviderStatus | null>(null);
  const [users, setUsers] = useState<SelfHostedUser[] | null>(null);
  const [usersError, setUsersError] = useState<string | null>(null);
  const loadUsers = useCallback(async () => {
    setUsersError(null);
    try { setUsers(await client.selfHostedUsers()); } catch (e) { setUsersError(errorMessage(e)); }
  }, [client]);
  useEffect(() => { void loadUsers(); }, [loadUsers]);

  if (owner.value.state === "none") return null;
  if (owner.value.state === "error") return <ErrorBox onRetry={() => void owner.load()}>{owner.value.message}</ErrorBox>;
  const { settings } = owner.value;

  return (
    <>
      <Section id="server" title={join("title")} description={t("description")}>
        <JoinMode
          value={settings.registrationMode} disabled={saving}
          onChange={(registrationMode) => {
            setSaving(true);
            client.updateSelfHostedSettings({ registrationMode })
              .then((s) => { owner.set(s); toast(t("saved"), "success"); }, (e) => toast(errorMessage(e), "error"))
              .finally(() => setSaving(false));
          }}
        />
      </Section>
      <Section id="server-models" title={t("models")}>
        <Rows data-testid="server-models">
          {LLM_PROVIDERS.map(({ id, name }) => {
            const s = settings.llm.find((x) => x.provider === id) ?? { provider: id, configured: false, source: "settings" as const };
            const fromEnv = s.configured && s.source === "env";
            return (
              <Row key={id} title={name} detail={[fromEnv ? t("fromEnv") : s.configured ? t("ready") : t("notSet"), s.model, s.baseUrl].filter(Boolean).join(" · ")}>
                <button type="button" className="btn btn-secondary btn-sm" aria-label={`${t(s.configured ? "change" : "add")}: ${name}`} data-testid={`server-model-${id}`} onClick={() => setEditing(s)}>{t(s.configured ? "change" : "add")}</button>
              </Row>
            );
          })}
        </Rows>
      </Section>
      <Section id="server-people" title={t("people")}>
        {usersError ? <ErrorBox onRetry={() => void loadUsers()}>{usersError}</ErrorBox>
          : !users ? <Skeleton className="h-[52px] w-full rounded-[16px]" />
          : (
            <Rows className="vx-fade" data-testid="server-people">
              {users.map((u) => (
                <Row key={u.id} leading={<span aria-hidden className="tile st-avatar">{(u.name || u.email).slice(0, 1)}</span>} title={<bdi>{u.name || u.email}</bdi>} detail={u.name ? <bdi>{u.email}</bdi> : undefined}>
                  <span className={u.role === "owner" ? "badge badge-accent" : "badge"}>{t(u.role)}</span>
                </Row>
              ))}
            </Rows>
          )}
      </Section>
      {editing && <EditProvider status={editing} onClose={() => setEditing(null)} onSaved={(s) => { owner.set(s); setEditing(null); toast(t("saved"), "success"); }} />}
    </>
  );
}

/** Mounted only while open, so a typed key is gone once the sheet closes. */
function EditProvider({ status, onClose, onSaved }: { status: LlmProviderStatus; onClose: () => void; onSaved: (s: SelfHostedSettings) => void }) {
  const { client } = useApp();
  const t = useT("app.selfHosted.setup");
  const common = useT("app.common");
  const [draft, setDraft] = useState<LlmDraft>({ provider: status.provider, secret: usesUrl(status.provider) ? status.baseUrl ?? "" : "", model: status.model ?? "" });
  const [missing, setMissing] = useState<"needKey" | "needUrl" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const llm = llmInput(draft);
    if (typeof llm === "string") { setMissing(llm); return; }
    setBusy(true); setError(null);
    try { onSaved(await client.updateSelfHostedSettings({ llm })); } catch (err) { setError(errorMessage(err)); setBusy(false); }
  }
  return (
    <Modal
      open size="sm" onClose={() => { if (!busy) onClose(); }} title={providerName(status.provider)} description={t("modelSub")}
      footer={<>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>{common("cancel")}</button>
        <button type="submit" form="llm-form" className="btn btn-primary" data-testid="server-model-save" disabled={busy}>{busy && <Spinner />}{common("save")}</button>
      </>}
    >
      <form id="llm-form" className="au-stack" onSubmit={(e) => void save(e)} noValidate>
        <LlmFields draft={draft} onChange={(d) => { setDraft(d); setMissing(null); }} error={missing} />
        {error && <ErrorBox>{error}</ErrorBox>}
      </form>
    </Modal>
  );
}
