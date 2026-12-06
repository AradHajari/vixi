"use client";
// Settings → "This computer" → "Run Vixi on this computer" (desktop app only; docs/perf/on-device-offload.md). The switch
// is the helper's `local_runner` setting: on, the agent runs on this computer while it is on and the cloud takes over when
// it sleeps; off, the cloud runs it. Default on.
import { useEffect, useState } from "react";
import { errorMessage } from "../../lib/hermes";
import { getHost, type Host, type LocalRunnerStatus } from "../../platform/host";
import { useT } from "../i18n/provider";
import { Spinner, Toggle } from "../ui";
import { Card, Group, SettingRow } from "./page-kit";

const STATES = new Set(["off", "preparing", "claiming", "starting", "running", "waiting", "standby", "stopping", "error"]);

export function LocalRunnerCard({ host = getHost() }: { host?: Host }) {
  const t = useT("app.settings.localRunner");
  const runner = host.localRunner;
  const [s, setS] = useState<LocalRunnerStatus | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!runner) return;
    let dead = false;
    const read = () => void runner.status().then((v) => { if (!dead) setS(v); }, () => { if (!dead) setS(null); });
    read();
    const iv = setInterval(read, 4000);
    return () => { dead = true; clearInterval(iv); };
  }, [runner]);
  if (!runner) return null;

  async function change(on: boolean) {
    setBusy(true);
    setErr(null);
    try { await runner!.set(on); setS(await runner!.status()); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  async function prefer(on: boolean) {
    setBusy(true);
    setErr(null);
    try { await runner!.setPreferred!(on); setS(await runner!.status()); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  const state = s ? (s.enabled ? (STATES.has(s.state) ? s.state : "preparing") : "off") : "unavailable";
  const detail = err ?? (state === "error" ? t("state.error", { detail: s?.detail || "?" }) : t(`state.${state}`));
  return (
    <Group id="local-runner" title={t("title")}>
      <Card>
        <SettingRow title={t("runHere")} htmlFor="local-runner-toggle" description={<><span>{t("hint")}</span><br /><span role="status" aria-live="polite" data-testid="local-runner-status" data-state={state}>{detail}</span></>} trailing>
          {s === undefined ? <Spinner /> : <Toggle id="local-runner-toggle" label={t("runHere")} checked={!!s?.enabled} disabled={busy || s === null} onChange={(v) => void change(v)} />}
        </SettingRow>
        {runner.setPreferred && s?.enabled ? (
          <SettingRow title={t("prefer")} htmlFor="local-runner-prefer" description={t("preferHint")} trailing>
            <Toggle id="local-runner-prefer" label={t("prefer")} checked={!!s?.preferred} disabled={busy} onChange={(v) => void prefer(v)} />
          </SettingRow>
        ) : null}
      </Card>
    </Group>
  );
}
