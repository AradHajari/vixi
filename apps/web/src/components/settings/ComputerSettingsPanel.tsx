import { useAtomValue } from "@effect/atom-react";
import type { ComputerAuditEntry, ComputerSettingsInput, EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { computerEnvironment } from "../../state/computer";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { ComputerSetupActions } from "../computer/ComputerSetupActions";
import { formatComputerAppName } from "../computer/computer.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

const EMPTY_AUDIT: ReadonlyArray<ComputerAuditEntry> = [];

/** Settings → Computer: whether agents may drive apps, on which computer, and what they did. */
export function ComputerSettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  if (environment === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="computer-use" title={gt`Computer use`}>
          {null}
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <ComputerSections key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function ComputerSections({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const dateFormat = new Intl.DateTimeFormat(useFormattingLocale(), {
    dateStyle: "short",
    timeStyle: "short",
  });
  const statusQuery = useEnvironmentQuery(computerEnvironment.status({ environmentId, input: {} }));
  const auditQuery = useEnvironmentQuery(
    computerEnvironment.audit({ environmentId, input: { limit: 50 } }),
  );
  const status = statusQuery.data;
  const audit = auditQuery.data ?? EMPTY_AUDIT;
  const update = useAtomCommand(computerEnvironment.updateSettings);
  const canUpdate = useAtomValue(computerEnvironment.updateSettings.permissionAtom(environmentId));
  const save = async (input: typeof ComputerSettingsInput.Type) => {
    const outcome = await update({ environmentId, input });
    if (outcome._tag === "Success") {
      statusQuery.refresh();
      auditQuery.refresh();
    }
  };
  const allowedApps = status?.allowedApps ?? [];
  const defaultId = status?.defaultComputerId ?? "local";

  return (
    <SettingsPageContainer>
      <SettingsSection id="computer-use" title={gt`Computer use`}>
        <SettingsRow
          id="computer-enabled"
          title={gt`Let agents use apps on your computers`}
          description={gt`Agents ask before controlling each app. You can stop them at any time.`}
          status={statusQuery.error ?? undefined}
          control={
            <Switch
              checked={status?.enabled ?? false}
              disabled={!canUpdate || status === null}
              onCheckedChange={(checked) => void save({ enabled: Boolean(checked) })}
              aria-label={gt`Let agents use apps on your computers`}
            />
          }
        />
        {status && status.computers.length > 0 ? (
          <SettingsRow
            id="computer-default"
            title={gt`Default computer`}
            description={gt`Where agents act unless a thread picks another computer.`}
            control={
              <Select
                value={defaultId}
                disabled={!canUpdate}
                onValueChange={(value) => {
                  if (typeof value === "string") void save({ defaultComputerId: value });
                }}
              >
                <SelectTrigger aria-label={gt`Default computer`}>
                  <SelectValue>
                    {status.computers.find((computer) => computer.computerId === defaultId)
                      ?.label ?? defaultId}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {status.computers.map((computer) => (
                    <SelectItem key={computer.computerId} value={computer.computerId}>
                      {computer.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        ) : null}
      </SettingsSection>

      {status && status.computers.length > 0 ? (
        <SettingsSection id="computer-hosts" title={gt`Computers`}>
          {status.computers.map((computer) => (
            <SettingsRow
              key={computer.computerId}
              title={computer.label}
              description={
                computer.local
                  ? gt`This computer`
                  : computer.reachable
                    ? gt`Linked computer`
                    : gt`Linked computer, not reachable`
              }
              status={
                computer.ready ? (
                  <Badge variant="success">{gt`Ready`}</Badge>
                ) : (
                  <Badge variant="warning">{gt`Needs setup`}</Badge>
                )
              }
              control={
                computer.ready ? null : (
                  <span className="flex flex-wrap items-center justify-end gap-2 text-xs">
                    <ComputerSetupActions computer={computer} />
                  </span>
                )
              }
            />
          ))}
        </SettingsSection>
      ) : null}

      {allowedApps.length > 0 ? (
        <SettingsSection
          id="computer-apps"
          title={gt`Apps agents have used`}
          description={gt`Revoking removes an app from the ones agents may always control.`}
        >
          {allowedApps.map((appId) => {
            const label = formatComputerAppName(appId);
            return (
              <SettingsRow
                key={appId}
                title={label}
                description={label !== appId ? appId : undefined}
                control={
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canUpdate}
                    onClick={() => void save({ revokeApps: [appId] })}
                  >
                    {gt({ context: "verb, remove an app's standing permission" })`Revoke`}
                  </Button>
                }
              />
            );
          })}
        </SettingsSection>
      ) : null}

      <SettingsSection id="computer-audit" title={gt`Recent activity`}>
        {audit.length === 0 ? (
          <p className="px-4 py-3 text-xs text-muted-foreground">
            {auditQuery.error ?? gt`Nothing yet.`}
          </p>
        ) : (
          <ol className="divide-y divide-border text-xs">
            {audit.toReversed().map((entry) => (
              <li
                key={`${entry.at}:${entry.threadId}:${entry.tool}`}
                className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2"
              >
                <time
                  className="shrink-0 text-muted-foreground tabular-nums"
                  dateTime={new Date(entry.at).toISOString()}
                >
                  {dateFormat.format(entry.at)}
                </time>
                <span className="font-mono">{entry.tool}</span>
                {entry.appId ? <span className="truncate">{entry.appId}</span> : null}
                <span className="ms-auto text-muted-foreground">{entry.outcome}</span>
              </li>
            ))}
          </ol>
        )}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
