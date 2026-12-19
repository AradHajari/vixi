import type { ComputerHost } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";

import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

/**
 * One button per missing permission. System Settings links only work on the machine they open
 * on, so they show for this computer in the desktop app; elsewhere the label says what to grant.
 */
export function ComputerSetupActions({ computer }: { readonly computer: ComputerHost }) {
  const gt = useGT();
  const bridge = window.desktopBridge;
  const open = async (url: string) => {
    const opened = await bridge?.openExternal(url).catch(() => false);
    if (!opened) toastManager.add({ type: "error", title: gt`Unable to open System Settings.` });
  };
  return computer.actions.map(({ permission, label, url }) =>
    url && computer.local && bridge ? (
      <Button key={permission} size="sm" variant="outline" onClick={() => void open(url)}>
        <ExternalLinkIcon />
        {label}
      </Button>
    ) : (
      <span key={permission} className="text-muted-foreground">
        {label}
      </span>
    ),
  );
}
