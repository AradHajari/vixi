"use client";
// Settings → Privacy and help → "Vixi AI app": the installed app's version, "Check for updates" and "Restart to update" (QA-006).
// Only in a shell with an update feed (Host.updater: the desktop app); the app also checks by itself and shows the same
// "Restart to update" notice when a version is ready.
import { useEffect, useState } from "react";
import { errorMessage } from "../../lib/hermes";
import { getHost, type Host } from "../../platform/host";
import { useT } from "../i18n/provider";
import { Spinner } from "../ui";
import { Card, Group, SettingRow } from "./page-kit";

type UpdateState = { kind: "idle" } | { kind: "checking" } | { kind: "latest" } | { kind: "ready"; version: string } | { kind: "installing"; version: string } | { kind: "failed"; message: string };

export function AppUpdatesCard({ host = getHost() }: { host?: Host }) {
  const t = useT("app.settings.updates");
  const [s, setS] = useState<UpdateState>({ kind: "idle" });
  const updater = host.updater;
  useEffect(() => updater?.onReady((version) => setS((cur) => (cur.kind === "installing" ? cur : { kind: "ready", version }))), [updater]);
  if (!updater) return null;

  async function check() {
    setS({ kind: "checking" });
    try {
      const found = await updater!.check();
      setS(found ? { kind: "ready", version: found.version } : { kind: "latest" });
    } catch (e) {
      setS({ kind: "failed", message: errorMessage(e) });
    }
  }
  async function install(version: string) {
    setS({ kind: "installing", version });
    try { await updater!.install(); } catch (e) { setS({ kind: "failed", message: errorMessage(e) }); }
  }

  const description = s.kind === "checking" ? t("checking")
    : s.kind === "latest" ? t("latest")
    : s.kind === "ready" || s.kind === "installing" ? t("ready", { version: s.version })
    : s.kind === "failed" ? t("failed", { error: s.message })
    : t("hint");
  return (
    <Group id="app-updates" title={t("title")}>
      <Card>
        <SettingRow title={host.version ? t("version", { version: host.version }) : t("title")} description={<span role="status" aria-live="polite" data-testid="app-update-status" data-state={s.kind}>{description}</span>} trailing>
          {s.kind === "ready" || s.kind === "installing"
            ? <button type="button" className="btn btn-primary btn-sm" data-testid="app-update-restart" disabled={s.kind === "installing"} onClick={() => void install(s.version)}>{s.kind === "installing" && <Spinner />}{t("restart")}</button>
            : <button type="button" className="btn btn-secondary btn-sm" data-testid="app-update-check" disabled={s.kind === "checking"} onClick={() => void check()}>{s.kind === "checking" && <Spinner />}{t("check")}</button>}
        </SettingRow>
      </Card>
    </Group>
  );
}
