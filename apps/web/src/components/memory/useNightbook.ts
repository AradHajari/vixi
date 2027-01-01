import { McpAppHostRefusal } from "@t3tools/client-runtime/mcp-apps";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  isNightbookError,
  type EnvironmentId,
  type NightbookRequestInput,
} from "@t3tools/contracts";
import {
  injectMcpAppCsp,
  injectMcpAppDocumentBootstrap,
  type McpAppReference,
} from "@t3tools/shared/mcpApp";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { randomUUID } from "~/lib/utils";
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

/** A page for the `srcDoc` of a frame, and the proof by which the app knows it. */
function framed(html: string) {
  const proof = randomUUID();
  return { proof, srcDoc: injectMcpAppDocumentBootstrap(injectMcpAppCsp(html, undefined), proof) };
}

/**
 * What an agent did with the memory, shown in the chat by Nightbook's own page. That page gets the
 * person's rights, as on the Memory page. One that only says it is Nightbook's stays with its agent.
 * In place of one from another version of Nightbook comes `page`, from the version that runs now.
 */
export function useNightbookCard(environmentId: EnvironmentId, app: McpAppReference) {
  const gt = useGT();
  const request = useNightbookRequest(environmentId);
  const check = useAtomCommand(nightbookEnvironment.card, { reportFailure: false });
  const [found, setFound] = useState<{
    readonly attachmentId: string;
    readonly isOwn: boolean;
    readonly page: ReturnType<typeof framed> | undefined;
  }>();
  const { attachmentId } = app;
  const known = found?.attachmentId === attachmentId ? found : undefined;
  // The app asks when it opens the card, and the page a moment later. That is one question.
  const asking = useRef<{ readonly id: string; readonly answer: ReturnType<typeof check> }>(null);
  const askWhose = (start: boolean) => {
    if (!start && asking.current?.id === attachmentId) return asking.current.answer;
    const answer = check({ environmentId, input: { attachmentId, start } });
    asking.current = { id: attachmentId, answer };
    void answer.then(() => {
      asking.current = null;
    });
    return answer;
  };

  /** Null for a page that is not Nightbook's. `clicked`: the person asks, not the page by itself. */
  const requests = useStableCallback(async (clicked: () => boolean) => {
    if (!app.resourceUri.startsWith("ui://nightbook/") || known?.isOwn === false) return null;
    if (known === undefined) {
      const result = await askWhose(clicked());
      // Also when this person may not change settings here, or the server is older.
      if (result._tag !== "Success") return null;
      if (result.value === "stopped") {
        throw new McpAppHostRefusal({ message: gt`Nightbook is stopped.` });
      }
      const owner = result.value;
      const page = typeof owner === "object" ? framed(owner.html) : undefined;
      // Several may have waited for this answer, and the page is replaced once.
      setFound((now) =>
        now?.attachmentId === attachmentId ? now : { attachmentId, isOwn: owner !== "other", page },
      );
      if (page) throw new McpAppHostRefusal({ message: "The app document was closed." });
      if (owner === "other") return null;
    }
    return nightbookRequests((input) =>
      request({ ...input, start: input.method !== "GET" || clicked() }),
    );
  });

  return { isOwn: known?.isOwn === true, page: known?.page, requests };
}
