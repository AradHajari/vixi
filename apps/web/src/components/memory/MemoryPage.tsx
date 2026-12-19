import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { MemoryApp } from "@vixi/memory/ui";
import "@vixi/memory/styles.css";
import { T, useGT, useMessages } from "gt-react";
import { type CSSProperties, useContext, useState } from "react";

import { useTheme } from "../../hooks/useTheme";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useMemorySupported } from "../../state/memory";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { getAppModalReturnThreadTarget } from "../sidebar/mainAppLocation";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { createVixiMemoryClient } from "./vixiMemoryClient";

// The shared Memory UI falls back to its own palette for any --vm-host-* token left unset.
const HOST_TOKENS = {
  "--vm-host-bg": "var(--background)",
  "--vm-host-fg": "var(--foreground)",
  "--vm-host-muted": "var(--muted-foreground)",
  "--vm-host-border": "var(--border)",
  "--vm-host-card": "var(--card)",
  "--vm-host-accent": "var(--primary)",
  "--vm-host-accent-fg": "var(--primary-foreground)",
  "--vm-host-danger": "var(--destructive)",
  "--vm-host-success": "var(--success)",
  "--vm-host-warning": "var(--warning)",
  "--vm-host-radius": "var(--radius)",
  "--vm-host-font": "var(--font-sans)",
  "--vm-host-mono": "var(--font-mono)",
  "--vm-host-focus": "var(--ring)",
} as CSSProperties;

/** The thread Memory opened over, so the primer preview shows what that thread's agent sees. */
function useMemoryTarget(): {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
} {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const [target] = useState(getAppModalReturnThreadTarget);
  if (target?.kind === "server") {
    return { environmentId: target.threadRef.environmentId, threadId: target.threadRef.threadId };
  }
  return { environmentId: primaryEnvironmentId, threadId: null };
}

export function MemoryPage() {
  const gt = useGT();
  const { environmentId, threadId } = useMemoryTarget();
  const supported = useMemorySupported(environmentId);
  return (
    <AppRouteModal label={gt`Memory`}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {environmentId !== null && supported ? (
          <MemoryBrowser key={environmentId} environmentId={environmentId} threadId={threadId} />
        ) : (
          <>
            <header className="flex min-h-12 shrink-0 items-center gap-2 border-b ps-5 pe-2">
              <WorkspaceBreadcrumb ariaLabel={gt`Memory breadcrumb`} className="min-w-0 flex-1">
                <WorkspaceBreadcrumbItem current>
                  <h1>
                    <T>Memory</T>
                  </h1>
                </WorkspaceBreadcrumbItem>
              </WorkspaceBreadcrumb>
              <AppRouteModalClose />
            </header>
            <WorkspacePageContainer width="wide">
              <p className="text-sm text-muted-foreground">
                {environmentId === null
                  ? gt`Connect an environment to see what agents remember.`
                  : gt`This environment doesn't support memory. Update it to use Memory.`}
              </p>
            </WorkspacePageContainer>
          </>
        )}
      </div>
    </AppRouteModal>
  );
}

function MemoryBrowser({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
}) {
  const registry = useContext(RegistryContext);
  const [client] = useState(() => createVixiMemoryClient({ registry, environmentId, threadId }));
  const { resolvedTheme } = useTheme();
  const m = useMessages();
  const navigate = useNavigate();
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" style={HOST_TOKENS}>
      <MemoryApp
        client={client}
        theme={resolvedTheme}
        t={m}
        headerEnd={<AppRouteModalClose />}
        onOpenThread={(id) =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId, threadId: id },
          })
        }
      />
    </div>
  );
}
