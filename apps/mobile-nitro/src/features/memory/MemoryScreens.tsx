import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  MemoryAction,
  MemoryItem,
  MemoryKind,
  MemoryState,
  MemoryTier,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, plural, part, type Msg } from "gt-i18n";
import { useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { type MessageResolver, m as mNow, useLocale, useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { memoryEnvironment, supportsMemory } from "../../state/memory.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert, showAlert } from "../../ui/uikit.ts";
import { ActionRow, Note, SettingsPage, TextBlock } from "../settings/controls.tsx";
import { type SettingsTarget, settingsTargetsAtom } from "../settings/EnvironmentPicker.tsx";

type Navigation = StackNavigationProp<SettingsRoutes>;
type ListedState = Extract<MemoryState, "active" | "archived">;

const LIST_LIMIT = 100;

const KIND_LABELS: Readonly<Record<MemoryKind, string | Msg>> = {
  relation: msg({ context: "memory kind" })`Relation`,
  preference: msg({ context: "memory kind" })`Preference`,
  fact: msg({ context: "memory kind" })`Fact`,
  rule: msg({ context: "memory kind" })`Rule`,
  procedure: msg({ context: "memory kind" })`Procedure`,
  decision: msg({ context: "memory kind" })`Decision`,
  insight: msg({ context: "memory kind" })`Insight`,
};

const TIER_LABELS: Readonly<Record<MemoryTier, string | Msg>> = {
  core: msg({ context: "memory strength" })`Core`,
  hot: msg({ context: "memory strength" })`Strong`,
  warm: msg({ context: "memory strength" })`Steady`,
  cool: msg({ context: "memory strength" })`Fading`,
  dormant: msg({ context: "memory strength" })`Dormant`,
};

/** Connected environments that serve memory; the Settings row and this page show only these. */
export const memoryTargetsAtom = Atom.make((get) =>
  get(settingsTargetsAtom).filter((target) => supportsMemory(target.serverConfig)),
).pipe(Atom.withLabel("nitro:memory-targets"));

function scopeLabel(scope: string): string {
  const separator = scope.indexOf(":");
  return separator === -1 ? scope : scope.slice(separator + 1) || scope;
}

function memorySummary(item: MemoryItem, resolve: MessageResolver): string {
  return [
    resolve(KIND_LABELS[item.kind]),
    resolve(TIER_LABELS[item.tier]),
    scopeLabel(item.scope),
  ].join(" · ");
}

function failureText(cause: Cause.Cause<unknown>, resolve: MessageResolver): string {
  if (Cause.hasInterruptsOnly(cause))
    return resolve(msg("The connection dropped before this finished."));
  const error = Cause.squash(cause);
  return errorDisplayMessage(error, resolve) ?? resolve(msg("Could not load memories."));
}

export function MemoryScreen() {
  const m = useMessages();
  const theme = useTheme();
  const targets = useAtomValue(memoryTargetsAtom);
  const [query, setQuery] = useState("");
  const [state, setState] = useState<ListedState>("active");
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        itemStyle="standard"
        title={{ text: m(msg("Memory")) }}
        search={{
          placeholder: m(msg("Search memories")),
          onChange: (text) => setQuery(text.trim()),
          debounceMs: 180,
        }}
      />
      <SettingsPage lazy>
        <SegmentedControl
          key="state"
          options={[
            { value: "active", label: m(msg({ context: "memory filter" })`Active`) },
            { value: "archived", label: m(msg({ context: "memory filter" })`Archived`) },
          ]}
          selected={state}
          onSelect={setState}
        />
        {targets.length === 0 ? (
          <Note key="empty">
            {m(msg("Connect an environment with memory to see what your agents remember."))}
          </Note>
        ) : null}
        {targets.map((target) => (
          <EnvironmentMemories
            key={target.environmentId}
            target={target}
            titled={targets.length > 1}
            query={query}
            state={state}
          />
        ))}
      </SettingsPage>
    </View>
  );
}

function EnvironmentMemories(props: {
  readonly target: SettingsTarget;
  readonly titled: boolean;
  readonly query: string;
  readonly state: ListedState;
}) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<Navigation>();
  const environmentId = props.target.environmentId;
  const result = useAtomValue(
    memoryEnvironment.list({
      environmentId,
      input: {
        ...(props.query === "" ? {} : { query: props.query }),
        states: [props.state],
        limit: LIST_LIMIT,
      },
    }),
  );
  const data = AsyncResult.getOrElse(result, () => null);
  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const status =
    result._tag === "Failure"
      ? failureText(result.cause, m)
      : data === null
        ? m(msg("Loading memories…"))
        : items.length > 0
          ? null
          : props.query !== ""
            ? m(msg("No memories match that search."))
            : props.state === "archived"
              ? m(msg("No archived memories."))
              : m(
                  msg("No memories yet. Agents save what they learn about you and your work here."),
                );

  return (
    <GroupedSection
      {...(props.titled ? { title: props.target.label } : {})}
      {...(total > items.length
        ? {
            footer: m(
              msg`Showing ${{ shown: items.length }} of ${{ total }}. Search to narrow the list.`,
            ),
          }
        : {})}
    >
      {status === null ? null : (
        <TextBlock
          key="status"
          lines={[status]}
          {...(result._tag === "Failure" ? { tone: "danger" as const } : {})}
        />
      )}
      {items.map((item) => (
        <Pressable
          key={item.id}
          onPress={() => navigation.push("MemoryDetail", { environmentId, memoryId: item.id })}
          layout={{
            flexDirection: "row",
            alignItems: "flex-start",
            gap: 12,
            paddingLeft: 18,
            paddingRight: 16,
            paddingTop: 12,
            paddingBottom: 12,
          }}
        >
          <View layout={{ flex: 1, gap: 4 }}>
            <Text fontSize={17} color={theme.foreground} numberOfLines={3}>
              {item.text}
            </Text>
            <Text fontSize={14} color={theme.secondary} numberOfLines={1} iosRenderer="core-text">
              {memorySummary(item, m)}
            </Text>
          </View>
          {item.pinned ? <Icon name="pin" size={15} color={theme.secondary} /> : null}
        </Pressable>
      ))}
    </GroupedSection>
  );
}

export function MemoryDetailScreen() {
  const m = useMessages();
  const locale = useLocale();
  const theme = useTheme();
  const navigation = useNavigation<Navigation>();
  const { environmentId, memoryId } = useRoute().params as SettingsRoutes["MemoryDetail"];
  const result = useAtomValue(memoryEnvironment.detail({ environmentId, input: { id: memoryId } }));
  const canWrite = useAtomValue(memoryEnvironment.action.permissionAtom(environmentId));
  const [busy, setBusy] = useState<MemoryAction | null>(null);
  const data = AsyncResult.getOrElse(result, () => null);

  const act = async (action: MemoryAction) => {
    setBusy(action);
    const outcome = await runAtomCommand(appAtomRegistry, memoryEnvironment.action, {
      environmentId,
      input: { id: memoryId, action },
    });
    setBusy(null);
    if (outcome._tag === "Failure") {
      if (!isAtomCommandInterrupted(outcome)) {
        const error = squashAtomCommandFailure(outcome);
        void showAlert(
          mNow(msg("Could not update memory")),
          errorDisplayMessage(error, mNow) ?? String(error),
        );
      }
      return;
    }
    if (action === "erase") navigation.goBack();
  };

  if (data === null) {
    return (
      <SettingsPage>
        {result._tag === "Failure" ? (
          <Note tone="danger">{failureText(result.cause, m)}</Note>
        ) : (
          <Note>{m(msg("Loading memory…"))}</Note>
        )}
      </SettingsPage>
    );
  }

  const memory = data.memory;
  const archived = memory.state === "archived";
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  const dateTimeFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: "short",
    timeStyle: "short",
  });
  const sources = data.episodes.filter(
    (episode) =>
      episode.threadId !== null || (episode.quote !== null && episode.quote !== memory.text),
  );
  const status =
    memory.state === "active"
      ? m(msg({ context: "memory filter" })`Active`)
      : memory.state === "archived"
        ? m(msg({ context: "memory filter" })`Archived`)
        : m(msg({ context: "memory filter" })`Replaced`);
  const facts: ReadonlyArray<readonly [string, string]> = [
    [m(msg("Kind")), m(KIND_LABELS[memory.kind])],
    [m(msg("Applies to")), scopeLabel(memory.scope)],
    [m(msg("Strength")), `${m(TIER_LABELS[memory.tier])} · ${Math.round(memory.weight * 100)}%`],
    [m(msg("Pinned")), memory.pinned ? m(msg("Yes")) : m(msg("No"))],
    [m(msg("Status")), status],
    [
      m(msg("Valid")),
      memory.validTo === null
        ? m(msg`Since ${{ from: dateFormat.format(memory.validFrom) }}`)
        : `${dateFormat.format(memory.validFrom)} – ${dateFormat.format(memory.validTo)}`,
    ],
    [
      m(msg("Reinforced")),
      m(
        msg`${plural(
          { count: memory.reinforcements },
          {
            one: part`${{ count: memory.reinforcements }} time`,
            other: part`${{ count: memory.reinforcements }} times`,
          },
        )}`,
      ),
    ],
    [m(msg("Saved by")), memory.origin === "user" ? m(msg("You")) : m(msg("An agent"))],
  ];
  const inert = !canWrite || busy !== null;

  return (
    <SettingsPage>
      <Text key="text" fontSize={19} color={theme.foreground} numberOfLines={0} lineHeight={26}>
        {memory.text}
      </Text>
      <GroupedSection key="details" title={m(msg("Details"))}>
        {facts.map(([label, value]) => (
          <GroupedRow key={label} title={label} detail={value} />
        ))}
      </GroupedSection>
      {memory.entities.length > 0 ? (
        <GroupedSection
          key="about"
          title={m(msg({ context: "memory section, the things a memory is about" })`About`)}
        >
          {memory.entities.map((entity) => (
            <GroupedRow
              key={`${entity.id}:${entity.role}`}
              title={entity.name}
              detail={entity.role}
            />
          ))}
        </GroupedSection>
      ) : null}
      {sources.length > 0 ? (
        <GroupedSection key="sources" title={m(msg("Sources"))}>
          {sources.map((episode) => {
            const quoted = episode.quote !== null && episode.quote !== memory.text;
            const when = dateTimeFormat.format(episode.at);
            return (
              <TextBlock
                key={episode.id}
                title={quoted ? (episode.quote ?? when) : when}
                lines={[quoted ? when : null, episode.provider]}
              />
            );
          })}
        </GroupedSection>
      ) : null}
      <GroupedSection
        key="actions"
        title={m(msg("Actions"))}
        {...(canWrite
          ? {}
          : { footer: m(msg("This session can view memories but not change them.")) })}
      >
        <ActionRow
          icon={memory.pinned ? "pin.slash" : "pin"}
          title={memory.pinned ? m(msg("Unpin")) : m(msg("Pin"))}
          busy={busy === "pin" || busy === "unpin"}
          disabled={inert}
          onPress={() => void act(memory.pinned ? "unpin" : "pin")}
        />
        {archived ? null : (
          <ActionRow
            icon="arrow.up.circle"
            title={m(msg("Strengthen"))}
            busy={busy === "boost"}
            disabled={inert}
            onPress={() => void act("boost")}
          />
        )}
        {archived ? null : (
          <ActionRow
            icon="arrow.down.circle"
            title={m(msg("Weaken"))}
            busy={busy === "decay"}
            disabled={inert}
            onPress={() => void act("decay")}
          />
        )}
        <ActionRow
          icon={archived ? "arrow.uturn.backward" : "archivebox"}
          title={archived ? m(msg("Restore")) : m(msg("Archive"))}
          busy={busy === "archive" || busy === "restore"}
          disabled={inert}
          onPress={() => void act(archived ? "restore" : "archive")}
        />
        <ActionRow
          icon="trash"
          title={m(msg("Erase"))}
          busy={busy === "erase"}
          disabled={inert}
          onPress={() =>
            void confirmAlert({
              title: m(msg("Erase this memory?")),
              message: m(
                msg(
                  "Its text is removed from this computer's memory and its history. Archive it instead if you might want it back.",
                ),
              ),
              confirmTitle: m(msg("Erase")),
              destructive: true,
            }).then((confirmed) => {
              if (confirmed) void act("erase");
            })
          }
        />
      </GroupedSection>
    </SettingsPage>
  );
}
