import { McpAppHostRefusal } from "@t3tools/client-runtime/mcp-apps";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  isNightbookError,
  type EnvironmentId,
  type NightbookCardOwner,
  type NightbookRequestInput,
} from "@t3tools/contracts";
import type { McpAppReference } from "@t3tools/shared/mcpApp";
import { useGT } from "gt-react";
import { useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { nightbookEnvironment } from "~/state/nightbook";
import { useAtomCommand } from "~/state/use-atom-command";

import { nightbookRequests } from "./nightbookHost";

/** Asks Nightbook on this computer, and refuses in the words its page shows. */
export function useNightbookRequest(environmentId: EnvironmentId, onStopped?: () => void) {
  const gt = useGT();
  const send = useAtomCommand(nightbookEnvironment.request, { reportFailure: false });
  return async (input: NightbookRequestInput) => {
    const result = await send({ environmentId, input });
    if (result._tag !== "Success") {
      const error = squashAtomCommandFailure(result);
      if (!isNightbookError(error)) throw error;
      const { message, help, needs, isNotFound = false } = error;
      throw new McpAppHostRefusal({ message, data: { error: message, help, needs }, isNotFound });
    }
    if (!result.value.installed) {
      throw new McpAppHostRefusal({ message: gt`Nightbook is not installed on this computer.` });
    }
    if (result.value.running) return result.value.answer;
    onStopped?.();
    throw new McpAppHostRefusal({ message: gt`Nightbook is stopped.` });
  };
}

/**
 * What an agent did with the memory, shown in the chat by Nightbook's own page. That page gets the
 * person's rights, as on the Memory page. One that only says it is Nightbook's stays with its agent.
 */
export function useNightbookCard(environmentId: EnvironmentId, app: McpAppReference) {
  const gt = useGT();
  const request = useNightbookRequest(environmentId);
  const check = useAtomCommand(nightbookEnvironment.card, { reportFailure: false });
  const [known, setKnown] = useState<{ attachmentId: string; owner: NightbookCardOwner }>();
  const { attachmentId } = app;
  const owner = known?.attachmentId === attachmentId ? known.owner : undefined;

  /** Null for a page that is not Nightbook's. `clicked`: the person asks, not the page by itself. */
  const requests = useStableCallback(async (clicked: () => boolean) => {
    if (!app.resourceUri.startsWith("ui://nightbook/") || owner === "other") return null;
    if (owner === undefined) {
      const result = await check({ environmentId, input: { attachmentId, start: clicked() } });
      // Also when this person may not change settings here, or the server is older.
      if (result._tag !== "Success") return null;
      if (result.value === "stopped") {
        throw new McpAppHostRefusal({ message: gt`Nightbook is stopped.` });
      }
      setKnown({ attachmentId, owner: result.value });
      if (result.value === "other") return null;
    }
    return nightbookRequests((input) =>
      request({ ...input, start: input.method !== "GET" || clicked() }),
    );
  });

  return { isOwn: owner === "nightbook", requests };
}
