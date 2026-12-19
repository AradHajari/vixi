import { useAtomValue } from "@effect/atom-react";
import type {
  BrowserExtensionDevice,
  BrowserExtensionState,
  EnvironmentId,
} from "@t3tools/contracts";
import { part, plural, T, useGT, Var } from "gt-react";
import { AppWindowIcon, CheckIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useClientSettings } from "~/hooks/useSettings";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatShortTimestamp } from "~/timestampFormat";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Radio, RadioGroup } from "../ui/radio-group";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Live extension state for one environment, plus whether this session may change it. */
export function useBrowserExtension(environmentId: EnvironmentId | null) {
  const query = useEnvironmentQuery(
    environmentId === null
      ? null
      : serverEnvironment.browserExtensionState({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.createBrowserExtensionPairing.permissionAtom(environmentId),
  );
  const state = query.data;
  // Only the server's default: agents never fall back to another paired browser on their own.
  const defaultDevice =
    state?.devices.find((device) => device.deviceId === state.defaultDeviceId) ?? null;
  return { state, error: query.error, canManage, defaultDevice };
}

/** The origin the extension connects to: the environment's own address, else this page's. */
export function useBrowserExtensionServer(environmentId: EnvironmentId | null): string {
  const base = useEnvironmentHttpBaseUrl(environmentId);
  return (base ?? window.location.origin).replace(/\/+$/, "");
}

function OnlineDot({ online }: { readonly online: boolean }) {
  return (
    <span
      aria-hidden
      className={`size-2 shrink-0 rounded-full ${online ? "bg-success" : "bg-muted-foreground/40"}`}
    />
  );
}

function CopyButton({ value, label }: { readonly value: string; readonly label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      onClick={() =>
        void writeTextToClipboard(value).then(
          () => setCopied(true),
          () => setCopied(false),
        )
      }
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  );
}

/**
 * Install, pair and status for Vixi for Chrome. One component, placed in Settings → Browser and in
 * the chat's Connect Chrome card.
 */
export function ConnectBrowserPanel({
  environmentId,
  state,
  canManage,
}: {
  readonly environmentId: EnvironmentId;
  readonly state: BrowserExtensionState | null;
  readonly canManage: boolean;
}) {
  const gt = useGT();
  const server = useBrowserExtensionServer(environmentId);
  const httpBase = useEnvironmentHttpBaseUrl(environmentId);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const createPairing = useAtomCommand(serverEnvironment.createBrowserExtensionPairing);
  const cancelPairing = useAtomCommand(serverEnvironment.cancelBrowserExtensionPairing);
  const openExtensionsPage = useAtomCommand(serverEnvironment.openBrowserExtensionsPage);
  const [openedExtensionsPage, setOpenedExtensionsPage] = useState(false);
  const [busy, setBusy] = useState(false);

  if (state === null) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>Checking for Vixi for Chrome…</T>
      </p>
    );
  }

  const online = state.devices.filter((device) => device.online);
  const pairing = state.pairing;
  const install = state.install;
  const hasInstallStep =
    state.devices.length === 0 &&
    (install.storeUrl !== null || install.folderPath !== null || install.downloadPath !== null);

  const connect = async () => {
    setBusy(true);
    await createPairing({ environmentId, input: { server } }).finally(() => setBusy(false));
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <OnlineDot online={online.length > 0} />
        <span className="min-w-0 truncate text-foreground">
          {online.length > 0
            ? gt`Connected · ${{ label: online.map((device) => device.label).join(", ") }}`
            : pairing !== null
              ? gt`Waiting for your browser to pair…`
              : state.devices.length > 0
                ? gt`Paired, but no browser is online`
                : gt`Not installed`}
        </span>
      </div>

      {hasInstallStep ? (
        <div className="flex min-w-0 flex-col gap-2">
          <h4 className="text-xs font-medium text-foreground">
            <T>1. Install the extension</T>
          </h4>
          {install.storeUrl !== null ? (
            <div>
              <Button
                type="button"
                size="sm"
                render={<a href={install.storeUrl} target="_blank" rel="noreferrer" />}
              >
                <T>Add to Chrome</T>
                <ExternalLinkIcon />
              </Button>
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-2">
              {install.folderPath !== null ? (
                <div className="flex min-w-0 items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-1">
                  <code className="min-w-0 flex-1 truncate text-xs">{install.folderPath}</code>
                  <CopyButton value={install.folderPath} label={gt`Copy folder path`} />
                </div>
              ) : null}
              <div className="flex flex-wrap items-center gap-1.5">
                {install.folderPath !== null && canManage ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void openExtensionsPage({ environmentId, input: {} }).then((result) => {
                        if (result._tag === "Success") setOpenedExtensionsPage(true);
                      })
                    }
                  >
                    <T>Open chrome://extensions</T>
                  </Button>
                ) : null}
                {install.downloadPath !== null ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    render={<a href={`${httpBase ?? ""}${install.downloadPath}`} download />}
                  >
                    <T>Download zip</T>
                  </Button>
                ) : null}
              </div>
              <ol className="list-decimal ps-5 text-xs text-muted-foreground">
                <li>
                  <T>In chrome://extensions, turn on Developer mode (top right).</T>
                </li>
                <li>
                  {openedExtensionsPage ? (
                    <T>
                      Click Load unpacked and pick the folder we just revealed (or the unzipped
                      download).
                    </T>
                  ) : (
                    <T>Click Load unpacked and pick the folder above (or the unzipped download).</T>
                  )}
                </li>
              </ol>
            </div>
          )}
        </div>
      ) : null}

      <div className="flex min-w-0 flex-col gap-2">
        {hasInstallStep ? (
          <h4 className="text-xs font-medium text-foreground">
            <T>2. Connect it</T>
          </h4>
        ) : null}
        {pairing !== null ? (
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <code className="font-mono text-2xl font-semibold tracking-widest text-foreground">
                {pairing.code}
              </code>
              <CopyButton value={pairing.code} label={gt`Copy pairing code`} />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                render={<a href={pairing.url} target="_blank" rel="noreferrer" />}
              >
                <T>Open pairing link</T>
                <ExternalLinkIcon />
              </Button>
              {canManage ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost-muted"
                  onClick={() => void cancelPairing({ environmentId, input: {} })}
                >
                  <T>Cancel</T>
                </Button>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {gt`Open the link in the browser with Vixi installed and accept its Connect prompt, or paste the code into the extension. Expires at ${{ time: formatShortTimestamp(pairing.expiresAt, timestampFormat) }}.`}
            </p>
          </div>
        ) : canManage ? (
          <div>
            <Button
              type="button"
              size="sm"
              variant={online.length > 0 ? "outline" : "default"}
              disabled={busy}
              onClick={() => void connect()}
            >
              {online.length > 0 ? <T>Connect another browser</T> : <T>Connect browser</T>}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>This connection lacks permission to pair browsers.</T>
          </p>
        )}
      </div>
    </div>
  );
}

/** Paired browsers with their live state; picks the default and disconnects. */
export function BrowserExtensionDevices({
  environmentId,
  state,
  canManage,
}: {
  readonly environmentId: EnvironmentId;
  readonly state: BrowserExtensionState;
  readonly canManage: boolean;
}) {
  const gt = useGT();
  const setDefault = useAtomCommand(serverEnvironment.setDefaultBrowserExtensionDevice);
  const revoke = useAtomCommand(serverEnvironment.revokeBrowserExtensionDevice);
  const [revoking, setRevoking] = useState<BrowserExtensionDevice | null>(null);

  return (
    <>
      <RadioGroup
        aria-label={gt`Default browser`}
        value={state.defaultDeviceId ?? ""}
        disabled={!canManage}
        onValueChange={(deviceId) =>
          void setDefault({
            environmentId,
            input: { deviceId: typeof deviceId === "string" && deviceId ? deviceId : null },
          })
        }
      >
        {state.devices.map((device) => {
          const count = device.tabs.length;
          return (
            <div key={device.deviceId} className="flex min-w-0 items-center gap-3">
              <Radio
                value={device.deviceId}
                aria-label={gt`Use ${{ label: device.label }} by default`}
              />
              <OnlineDot online={device.online} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm text-foreground">{device.label}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {device.online
                    ? gt`${{ browser: device.browser }} · Online · ${plural({ count }, { one: part`${{ count }} tab`, other: part`${{ count }} tabs` })}`
                    : gt`${{ browser: device.browser }} · Offline`}
                </div>
              </div>
              {canManage ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost-destructive"
                  onClick={() => setRevoking(device)}
                >
                  <T>Disconnect</T>
                </Button>
              ) : null}
            </div>
          );
        })}
      </RadioGroup>
      <AlertDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
      >
        {revoking !== null ? (
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>{gt`Disconnect ${{ label: revoking.label }}?`}</AlertDialogTitle>
              <AlertDialogDescription>
                <T>Agents can no longer use this browser. Pair it again to reconnect.</T>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" />}>
                <T>Cancel</T>
              </AlertDialogClose>
              <Button
                variant="destructive"
                onClick={() => {
                  void revoke({ environmentId, input: { deviceId: revoking.deviceId } });
                  setRevoking(null);
                }}
              >
                <T>Disconnect</T>
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        ) : null}
      </AlertDialog>
    </>
  );
}

/**
 * The Settings → Browser `?pair=` landing: the extension's content script reads this tag and offers
 * one-click pairing.
 */
export function BrowserPairLanding({
  environmentId,
  code,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly code: string;
}) {
  const server = useBrowserExtensionServer(environmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the pairing code to the extension's content script through document.head.
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "vixi-browser-pair";
    meta.content = JSON.stringify({ code, server });
    document.head.append(meta);
    return () => meta.remove();
  }, [code, server]);
  return (
    <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-foreground">
      <T>
        Click the Vixi extension's Connect prompt to pair this browser with code{" "}
        <code className="font-mono">
          <Var>{code}</Var>
        </code>
        .
      </T>
    </p>
  );
}

function ConnectBrowserDialog({
  environmentId,
  open,
  onOpenChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { state, canManage } = useBrowserExtension(open ? environmentId : null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Connect Chrome</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <ConnectBrowserPanel environmentId={environmentId} state={state} canManage={canManage} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/** Compact preview-toolbar entry: the default paired browser, switching it, or pairing one. */
export function BrowserExtensionPickerMenu({
  environmentId,
  onWatchLive,
}: {
  readonly environmentId: EnvironmentId;
  /** Shows the device's current tab live in the preview panel. */
  readonly onWatchLive?: (deviceId: string) => void;
}) {
  const gt = useGT();
  const { state, canManage, defaultDevice } = useBrowserExtension(environmentId);
  const setDefault = useAtomCommand(serverEnvironment.setDefaultBrowserExtensionDevice);
  const [connectOpen, setConnectOpen] = useState(false);
  if (state === null || (!canManage && state.devices.length === 0)) return null;

  return (
    <>
      <Menu>
        <SharedTooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button variant="ghost" size="icon-xs" type="button" aria-label={gt`Your Chrome`} />
              }
            />
          }
          label={
            defaultDevice
              ? gt`Your Chrome: ${{ label: defaultDevice.label }}`
              : gt`Connect your Chrome`
          }
        >
          <span className="relative inline-flex">
            <AppWindowIcon />
            {defaultDevice ? (
              <span className="absolute -end-0.5 -bottom-0.5">
                <OnlineDot online={defaultDevice.online} />
              </span>
            ) : null}
          </span>
        </SharedTooltipTrigger>
        <MenuPopup align="end">
          {state.devices.length > 0 ? (
            <MenuGroup>
              <MenuGroupLabel>
                <T>Agents use</T>
              </MenuGroupLabel>
              <MenuRadioGroup
                value={defaultDevice?.deviceId ?? ""}
                onValueChange={(deviceId) => {
                  if (typeof deviceId === "string" && deviceId && canManage) {
                    void setDefault({ environmentId, input: { deviceId } });
                  }
                }}
              >
                {state.devices.map((device) => (
                  <MenuRadioItem
                    key={device.deviceId}
                    value={device.deviceId}
                    disabled={!canManage}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <OnlineDot online={device.online} />
                      <span className="truncate">{device.label}</span>
                    </span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
          ) : null}
          {onWatchLive && defaultDevice?.online ? (
            <>
              <MenuSeparator />
              <MenuItem onClick={() => onWatchLive(defaultDevice.deviceId)}>
                <T>Watch live here</T>
              </MenuItem>
            </>
          ) : null}
          {canManage ? (
            <>
              {state.devices.length > 0 ? <MenuSeparator /> : null}
              <MenuItem onClick={() => setConnectOpen(true)}>
                <T>Connect Chrome…</T>
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      <ConnectBrowserDialog
        environmentId={environmentId}
        open={connectOpen}
        onOpenChange={setConnectOpen}
      />
    </>
  );
}

/** Inline card for the agent's `preview_connect_browser` call, driven by live extension state. */
export function ConnectBrowserRequestCard({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const { state, canManage } = useBrowserExtension(environmentId);
  return (
    <section
      data-v2-item-type="preview_connect_browser"
      className="flex min-w-0 flex-col rounded-xl border border-border/60 bg-card p-1"
    >
      <div className="flex min-h-9 min-w-0 items-center gap-2 px-2.5 pb-1">
        <AppWindowIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
        <h3 className="min-w-0 flex-1 text-sm font-medium text-foreground">
          <T>Connect Chrome</T>
        </h3>
      </div>
      <div className="min-w-0 rounded-lg border border-border bg-background px-3 py-2.5">
        <ConnectBrowserPanel environmentId={environmentId} state={state} canManage={canManage} />
      </div>
    </section>
  );
}
