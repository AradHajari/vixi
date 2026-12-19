import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { memoryEnvironment, useMemorySupported } from "../../state/memory";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** Settings → Memory: what agents may save on their own, and syncing memory across devices. */
export function MemorySettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  const supported = useMemorySupported(environment?.environmentId ?? null);
  if (environment === null || !supported) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="memory" title={gt`Memory`}>
          <p className="px-4 py-3 text-xs text-muted-foreground">
            {environment === null
              ? gt`Connect an environment to manage memory.`
              : gt`This environment doesn't support memory. Update it to use Memory.`}
          </p>
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <MemorySections key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function MemorySections({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const captureEnabled = useScopedSettings((settings) => settings.memoryCaptureEnabled);
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsPageContainer>
      <SettingsSection id="memory" title={gt`Memory`}>
        <SettingsRow
          id="memory-capture"
          serverScoped
          settingKeys={["memoryCaptureEnabled"]}
          title={gt`Save lasting facts from your messages`}
          description={gt`After a turn, a small model saves preferences and facts you stated, so every agent can use them later. You can undo each save. Uses your text generation model.`}
          control={
            <ScopedSwitch
              settingKeys={["memoryCaptureEnabled"]}
              checked={captureEnabled}
              onCheckedChange={(checked) =>
                updateSettings({ memoryCaptureEnabled: Boolean(checked) })
              }
              aria-label={gt`Save lasting facts from your messages`}
            />
          }
        />
        <SettingsRow
          id="memory-open"
          title={gt`Browse memory`}
          description={gt`See, edit, and connect what agents remember, and test what they would recall.`}
          control={
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/memory" })}>
              {gt({ context: "button, open the Memory view" })`Open memory`}
            </Button>
          }
        />
      </SettingsSection>
      <MemorySyncSection environmentId={environmentId} />
    </SettingsPageContainer>
  );
}

function MemorySyncSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const dateFormat = new Intl.DateTimeFormat(useFormattingLocale(), {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const statusQuery = useEnvironmentQuery(
    memoryEnvironment.syncStatus({ environmentId, input: {} }),
  );
  const syncNow = useAtomCommand(memoryEnvironment.syncNow);
  const canSync = useAtomValue(memoryEnvironment.syncNow.permissionAtom(environmentId));
  const [syncing, setSyncing] = useState(false);
  const status = statusQuery.data;
  const run = async () => {
    setSyncing(true);
    const outcome = await syncNow({ environmentId, input: {} });
    setSyncing(false);
    if (outcome._tag === "Success") statusQuery.refresh();
  };
  return (
    <SettingsSection
      id="memory-sync"
      title={gt`Sync`}
      description={gt`Memory syncs end-to-end encrypted through a folder you already sync, such as iCloud Drive, an S3-compatible bucket, or directly with linked devices that have full access. Only your devices hold the key.`}
    >
      <SettingsRow
        id="memory-sync-status"
        title={
          status?.enabled
            ? gt`Syncing through ${status.transport ?? ""}`
            : gt({ context: "memory sync status" })`Sync is off`
        }
        description={
          status?.enabled
            ? (status.target ?? undefined)
            : gt`On this computer, run "memory sync setup --icloud" to start, then "memory sync key" here and "memory sync join" on your other devices.`
        }
        status={
          status?.lastError ? (
            <Badge variant="error">{gt`Sync error`}</Badge>
          ) : status?.enabled ? (
            <Badge variant="success">{gt`On`}</Badge>
          ) : undefined
        }
        control={
          status?.enabled ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!canSync || syncing}
              onClick={() => void run()}
            >
              {syncing ? gt`Syncing…` : gt`Sync now`}
            </Button>
          ) : null
        }
      />
      {status?.lastError ? (
        <p className="px-4 pb-3 text-xs text-destructive-foreground wrap-anywhere">
          {status.lastError}
        </p>
      ) : null}
      {status?.enabled ? (
        <SettingsRow
          id="memory-sync-last"
          title={gt`Last synced`}
          description={
            status.lastSyncedAt === null ? gt`Not yet` : dateFormat.format(status.lastSyncedAt)
          }
          status={
            status.pendingOps > 0 ? (
              <Badge variant="outline">{gt`${status.pendingOps} changes waiting`}</Badge>
            ) : undefined
          }
        />
      ) : null}
      {status?.enabled
        ? status.devices.map((device) => (
            <SettingsRow
              key={device.deviceId}
              title={device.name ?? device.deviceId}
              description={
                device.deviceId === status.deviceId
                  ? gt`This device`
                  : device.lastSeenAt === null
                    ? gt`Not seen yet`
                    : gt`Last seen ${dateFormat.format(device.lastSeenAt)}`
              }
            />
          ))
        : null}
    </SettingsSection>
  );
}
