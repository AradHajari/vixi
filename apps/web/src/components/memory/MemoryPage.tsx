import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT, useLocale } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { mountMemory, type Mounted, type Request, type Strings } from "vixi-memory/ui";

import { useTheme } from "../../hooks/useTheme";
import { memoryRequest, useMemoryEnvironments } from "../../state/memory";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const SETUP_URL = "https://tavix.dev/memory#start";

export function MemoryPage() {
  const gt = useGT();
  const title = gt({ context: "what agents remember about the user" })`Memory`;
  const environments = useMemoryEnvironments();
  const [chosenId, setChosenId] = useState<EnvironmentId | null>(null);
  const shown =
    environments.find(({ environmentId }) => environmentId === chosenId) ?? environments[0];

  return (
    <AppRouteModal label={title}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex min-h-12 shrink-0 items-center gap-1 border-b ps-5 pe-2">
          <h1 className="me-auto truncate font-medium text-base sm:text-sm">{title}</h1>
          {shown && environments.length > 1 ? (
            <Select
              value={shown.environmentId}
              onValueChange={(value) => setChosenId(value)}
              items={environments.map(({ environmentId, label }) => ({
                value: environmentId,
                label,
              }))}
            >
              <SelectTrigger size="sm" variant="ghost" aria-label={gt`Computer`}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {environments.map(({ environmentId, label }) => (
                  <SelectItem key={environmentId} value={environmentId}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            render={<a href={SETUP_URL} target="_blank" rel="noreferrer" />}
          >
            <T>Connect your agents</T>
            <ArrowUpRightIcon />
          </Button>
          <AppRouteModalClose />
        </header>
        {shown ? (
          <MemoryMap key={shown.environmentId} environmentId={shown.environmentId} />
        ) : (
          <p className="m-auto max-w-sm p-6 text-center text-sm text-muted-foreground">
            <T>Connect to a computer whose settings you may change to see its memory.</T>
          </p>
        )}
      </div>
    </AppRouteModal>
  );
}

function MemoryMap({ environmentId }: { environmentId: EnvironmentId }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef<Mounted | null>(null);
  const { resolvedTheme } = useTheme();
  const locale = useLocale();
  const strings = useMemoryStrings();
  const request = useAtomCommand(memoryRequest, { reportFailure: false });

  const mount = useEffectEvent((host: HTMLElement, locale: string) =>
    mountMemory(host, {
      theme: resolvedTheme,
      locale,
      strings,
      send: async (input: Request) => {
        const result = await request({ environmentId, input });
        if (result._tag === "Success") return result.value;
        throw squashAtomCommandFailure(result);
      },
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the map draws itself on a canvas and keeps its own state
  useEffect(() => {
    if (!hostRef.current) return;
    const mounted = mount(hostRef.current, locale);
    mountedRef.current = mounted;
    return () => mounted.destroy();
  }, [locale]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- passes the app's theme on to the canvas
  useEffect(() => mountedRef.current?.setTheme(resolvedTheme), [resolvedTheme]);

  return <div ref={hostRef} className="min-h-0 flex-1" />;
}

/** The map fills `{when}` and the like itself, so each placeholder is passed through as it is. */
function useMemoryStrings(): Strings {
  const gt = useGT();
  const [when, n, project, agent, date, reason, question] = [
    "{when}",
    "{n}",
    "{project}",
    "{agent}",
    "{date}",
    "{reason}",
    "{question}",
  ];
  return {
    search: gt`Search your memory`,
    everything: gt`Everything, strongest first`,
    results: gt`What an agent would find`,
    noResults: gt`Nothing about that is saved.`,
    emptyTitle: gt`Nothing remembered yet`,
    emptyBody: gt`Connect your agents once, then talk to them as usual. What they learn about you shows up here.`,
    add: gt`Add a memory`,
    addHint: gt`One fact, in a sentence`,
    save: gt`Save`,
    cancel: gt`Cancel`,
    close: gt`Close`,
    zoomIn: gt`Zoom in`,
    zoomOut: gt`Zoom out`,
    fit: gt`Show everything`,
    replay: gt`Replay how it grew`,
    stop: gt({ context: "stops a replay" })`Stop`,
    name: gt`Name`,
    strength: gt({ context: "how strongly something is remembered" })`Strength`,
    memory: gt({ context: "one remembered fact" })`Memory`,
    about: gt({ context: "what a remembered fact is about" })`About`,
    addAbout: gt`Add a person, project or tool`,
    remove: gt`Remove`,
    connections: gt({ context: "links between remembered things" })`Connections`,
    addConnection: gt`Add a connection`,
    relation: gt({ context: "example of a link between two things" })`is related to`,
    otherThing: gt`Name`,
    memories: gt({ context: "remembered facts" })`Memories`,
    pin: gt`Always keep strong`,
    pinned: gt`Pinned, so it does not fade`,
    timesOnce: gt`Came up once, ${{ when }}`,
    times: gt`Came up ${{ n }} times, last ${{ when }}`,
    onlyIn: gt`Only used in ${{ project }}`,
    answers: gt`Answers: ${{ question }}`,
    savedBy: gt`Saved by ${{ agent }} on ${{ date }}`,
    before: gt`It used to say`,
    forget: gt({ context: "delete a remembered fact" })`Forget`,
    forgotten: gt({ context: "a remembered fact was deleted" })`Forgotten`,
    undo: gt`Undo`,
    failed: gt`That did not work: ${{ reason }}`,
    agentSaved: gt({
      context: "shown on the map beside a remembered fact",
    })`${{ agent }} saved this`,
    agentRead: gt({
      context: "shown on the map beside a remembered fact",
    })`${{ agent }} looked this up`,
    together: gt({
      context: "between two names, on the map: things that are remembered together",
    })`comes up with`,
    unconfirmed: gt`An agent noted this, and you never said it. Others are told to ask you first.`,
    confirm: gt({ context: "button, confirms that a remembered fact is correct" })`It is right`,
    legend: gt`Bigger and thicker is stronger: it came up often, and lately.`,
  };
}
