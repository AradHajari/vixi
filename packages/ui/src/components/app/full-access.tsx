"use client";
// Settings → "Full access to this computer" (desktop app only). Off (default): Vixi's terminal is boxed into the allowed folders.
// On: Vixi can run commands and read or change files anywhere the person can (their keychain, SSH keys, every folder). Asked in a
// native dialog before it turns on; each computer has its own switch.
import { useEffect, useState } from "react";
import { errorMessage } from "../../lib/hermes";
import { getHost, type Host } from "../../platform/host";
import { useT } from "../i18n/provider";
import { Spinner, Toggle } from "../ui";
import { Card, Group, SettingRow } from "./page-kit";

export function FullAccessCard({ host = getHost() }: { host?: Host }) {
  const t = useT("app.settings.fullAccess");
  const fa = host.fullAccess;
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (fa) void fa.get().then(setOn, () => setOn(false)); }, [fa]);
  if (!fa) return null;
  async function change(v: boolean) {
    setBusy(true); setErr(null);
    try { await fa!.set(v); setOn(v); } catch (e) { const m = errorMessage(e); if (m !== "cancelled") setErr(m); } finally { setBusy(false); }
  }
  return (
    <Group id="full-access" title={t("title")}>
      <Card>
        <SettingRow title={t("label")} htmlFor="full-access-toggle" description={<><span>{err ?? (on ? t("onHint") : t("hint"))}</span></>} trailing>
          {on === null ? <Spinner /> : <Toggle id="full-access-toggle" label={t("label")} checked={on} disabled={busy} onChange={(v) => void change(v)} />}
        </SettingRow>
      </Card>
    </Group>
  );
}
