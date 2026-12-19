import { useAtomValue } from "@effect/atom-react";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, MemoryAction, MemoryItem, MemoryState } from "@t3tools/contracts";
import { getMessages, plural, part, useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useSearchToolbarInset } from "../../components/ui/useBarInset";
import { memoryEnvironment, supportsMemory } from "../../state/memory";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  useSettingsEnvironmentFilter,
  type SettingsTarget,
} from "../settings/settings-environment-filter";
import { MEMORY_KIND_LABELS, MEMORY_TIER_LABELS, memoryScopeLabel } from "./memoryLabels";

const LIST_LIMIT = 100;

type ListedState = Extract<MemoryState, "active" | "archived">;

function rowClassName(index: number) {
  return index === 0 ? undefined : "border-t border-border-subtle";
}

export function SettingsMemoryRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { availableTargets, selectedTargets } = useSettingsEnvironmentFilter();
  const environmentMenu = useSettingsEnvironmentMenu();
  const [query, setQuery] = useState("");
  const [state, setState] = useState<ListedState>("active");
  const settledQuery = useDebouncedValue(query.trim(), 180);
  const environments = selectedTargets.filter((target) => supportsMemory(target.serverConfig));
  const search = {
    value: query,
    onChangeText: setQuery,
    placeholder: gt`Search memories`,
    clearAccessibilityLabel: gt`Clear memory search`,
  };
  const searchInset = useSearchToolbarInset(search);

  return (
    <SettingsScreen title={gt`Memory`} search={search} menus={[environmentMenu]}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{
          paddingBottom:
            searchInset + (Platform.OS === "ios" ? 18 : Math.max(insets.bottom, 18) + 18),
        }}
      >
        <SegmentedControl
          variant="card"
          options={[
            { value: "active", label: gt({ context: "memory filter" })`Active` },
            { value: "archived", label: gt({ context: "memory filter" })`Archived` },
          ]}
          selected={state}
          onSelect={setState}
        />
        {environments.length > 0 ? (
          environments.map((environment) => (
            <EnvironmentMemories
              key={environment.environmentId}
              environment={environment}
              titled={environments.length > 1}
              query={settledQuery}
              state={state}
            />
          ))
        ) : (
          <Text className="px-2 text-base text-foreground-muted">
            {availableTargets.some((target) => supportsMemory(target.serverConfig))
              ? gt`No environments match these filters. Change the filter above.`
              : gt`Connect an environment with memory to see what your agents remember.`}
          </Text>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

function EnvironmentMemories(props: {
  readonly environment: SettingsTarget;
  readonly titled: boolean;
  readonly query: string;
  readonly state: ListedState;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const environmentId = props.environment.environmentId;
  const list = useEnvironmentQuery(
    memoryEnvironment.list({
      environmentId,
      input: {
        ...(props.query === "" ? {} : { query: props.query }),
        states: [props.state],
        limit: LIST_LIMIT,
      },
    }),
  );
  const items = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const status = list.error
    ? list.error
    : !list.data
      ? gt`Loading memories…`
      : items.length > 0
        ? null
        : props.query !== ""
          ? gt`No memories match that search.`
          : props.state === "archived"
            ? gt`No archived memories.`
            : gt`No memories yet. Agents save what they learn about you and your work here.`;

  return (
    <SettingsSection
      {...(props.titled ? { title: props.environment.label } : {})}
      {...(total > items.length
        ? {
            footer: gt`Showing ${{ shown: items.length }} of ${{ total }}. Search to narrow the list.`,
          }
        : {})}
    >
      {status !== null ? (
        <Text
          className={
            list.error
              ? "p-4 text-base text-danger-foreground"
              : "p-4 text-base text-foreground-muted"
          }
        >
          {status}
        </Text>
      ) : (
        items.map((item, index) => (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityLabel={[item.text, memorySummary(item, m), item.pinned ? gt`Pinned` : null]
              .filter(Boolean)
              .join(", ")}
            onPress={() =>
              navigation.navigate("SettingsMemoryDetail", { environmentId, memoryId: item.id })
            }
            className={`flex-row items-start gap-3 px-4 py-3 active:opacity-70 ${rowClassName(index) ?? ""}`}
          >
            <View className="min-w-0 flex-1 gap-1">
              <Text textRole="body" className="text-foreground" numberOfLines={3}>
                {item.text}
              </Text>
              <Text textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
                {memorySummary(item, m)}
              </Text>
            </View>
            {item.pinned ? (
              <SymbolView name="pin" size={16} tintColorClassName="accent-foreground-muted" />
            ) : null}
          </Pressable>
        ))
      )}
    </SettingsSection>
  );
}

function memorySummary(item: MemoryItem, m: ReturnType<typeof useMessages>) {
  return [
    m(MEMORY_KIND_LABELS[item.kind]),
    m(MEMORY_TIER_LABELS[item.tier]),
    memoryScopeLabel(item.scope),
  ].join(" · ");
}

type MemoryDetailProps = StaticScreenProps<{
  readonly environmentId: EnvironmentId;
  readonly memoryId: string;
}>;

export function SettingsMemoryDetailRouteScreen({ route }: MemoryDetailProps) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { environmentId, memoryId } = route.params;
  const detail = useEnvironmentQuery(
    memoryEnvironment.detail({ environmentId, input: { id: memoryId } }),
  );
  const canWrite = useAtomValue(memoryEnvironment.action.permissionAtom(environmentId));
  const runAction = useAtomCommand(memoryEnvironment.action, {
    label: "memory action",
    reportFailure: false,
  });
  const [busy, setBusy] = useState<MemoryAction | null>(null);

  const act = async (action: MemoryAction) => {
    const failureTitle = gt`Could not update memory`;
    setBusy(action);
    const result = await runAction({ environmentId, input: { id: memoryId, action } });
    setBusy(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const resolve = await getMessages();
      Dialog.alert(failureTitle, atomCommandFailureMessage(result, resolve));
      return;
    }
    if (action === "erase") navigation.goBack();
  };

  const data = detail.data;
  if (!data) {
    return (
      <SettingsScreen title={gt`Memory`}>
        <View className="flex-1 items-center justify-center px-6">
          <Text
            className={
              detail.error
                ? "text-center text-base text-danger-foreground"
                : "text-center text-base text-foreground-muted"
            }
          >
            {detail.error ?? gt`Loading memory…`}
          </Text>
        </View>
      </SettingsScreen>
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
  const facts: ReadonlyArray<readonly [string, string]> = [
    [gt`Kind`, m(MEMORY_KIND_LABELS[memory.kind])],
    [gt`Applies to`, memoryScopeLabel(memory.scope)],
    [gt`Strength`, `${m(MEMORY_TIER_LABELS[memory.tier])} · ${Math.round(memory.weight * 100)}%`],
    [gt`Pinned`, memory.pinned ? gt`Yes` : gt`No`],
    [
      gt`Status`,
      memory.state === "active"
        ? gt({ context: "memory filter" })`Active`
        : memory.state === "archived"
          ? gt({ context: "memory filter" })`Archived`
          : gt({ context: "memory filter" })`Replaced`,
    ],
    [
      gt`Valid`,
      memory.validTo === null
        ? gt`Since ${{ from: dateFormat.format(memory.validFrom) }}`
        : `${dateFormat.format(memory.validFrom)} – ${dateFormat.format(memory.validTo)}`,
    ],
    [
      gt`Reinforced`,
      gt`${plural(
        { count: memory.reinforcements },
        {
          one: part`${{ count: memory.reinforcements }} time`,
          other: part`${{ count: memory.reinforcements }} times`,
        },
      )}`,
    ],
    [gt`Saved by`, memory.origin === "user" ? gt`You` : gt`An agent`],
  ];

  return (
    <SettingsScreen title={gt`Memory`}>
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        showsVerticalScrollIndicator={false}
      >
        <Text selectable textRole="body" className="px-1 text-lg leading-normal text-foreground">
          {memory.text}
        </Text>

        <SettingsSection title={gt`Details`}>
          {facts.map(([label, value], index) => (
            <View key={label} className={rowClassName(index)}>
              <ListRowLayout label={label} detail={value} />
            </View>
          ))}
        </SettingsSection>

        {memory.entities.length > 0 ? (
          <SettingsSection
            title={gt({ context: "memory section, the things a memory is about" })`About`}
          >
            {memory.entities.map((entity, index) => (
              <View key={`${entity.id}:${entity.role}`} className={rowClassName(index)}>
                <ListRowLayout label={entity.name} detail={entity.role} />
              </View>
            ))}
          </SettingsSection>
        ) : null}

        {sources.length > 0 ? (
          <SettingsSection title={gt`Sources`}>
            {sources.map((episode, index) => (
              <View key={episode.id} className={rowClassName(index)}>
                <ListRowLayout
                  label={
                    episode.quote !== null && episode.quote !== memory.text
                      ? episode.quote
                      : dateTimeFormat.format(episode.at)
                  }
                  description={[
                    ...(episode.quote !== null && episode.quote !== memory.text
                      ? [dateTimeFormat.format(episode.at)]
                      : []),
                    ...(episode.provider ? [episode.provider] : []),
                  ].join(" · ")}
                />
              </View>
            ))}
          </SettingsSection>
        ) : null}

        <SettingsSection
          title={gt`Actions`}
          {...(canWrite ? {} : { footer: gt`This session can view memories but not change them.` })}
        >
          <ListActionRow
            icon={memory.pinned ? "pin.slash" : "pin"}
            label={memory.pinned ? gt`Unpin` : gt`Pin`}
            description={
              memory.pinned ? undefined : gt`Pinned memories never fade and are always recalled.`
            }
            disabled={!canWrite || busy !== null}
            loading={busy === "pin" || busy === "unpin"}
            onPress={() => void act(memory.pinned ? "unpin" : "pin")}
          />
          {archived ? null : (
            <>
              <View className={rowClassName(1)}>
                <ListActionRow
                  icon="arrow.up.circle"
                  label={gt`Strengthen`}
                  disabled={!canWrite || busy !== null}
                  loading={busy === "boost"}
                  onPress={() => void act("boost")}
                />
              </View>
              <View className={rowClassName(1)}>
                <ListActionRow
                  icon="arrow.down.circle"
                  label={gt`Weaken`}
                  disabled={!canWrite || busy !== null}
                  loading={busy === "decay"}
                  onPress={() => void act("decay")}
                />
              </View>
            </>
          )}
          <View className={rowClassName(1)}>
            <ListActionRow
              icon={archived ? "arrow.uturn.backward" : "archivebox"}
              label={archived ? gt`Restore` : gt`Archive`}
              description={archived ? undefined : gt`Agents stop recalling it. You can restore it.`}
              disabled={!canWrite || busy !== null}
              loading={busy === "archive" || busy === "restore"}
              onPress={() => void act(archived ? "restore" : "archive")}
            />
          </View>
          <View className={rowClassName(1)}>
            <ListActionRow
              icon="trash"
              tone="danger"
              label={gt`Erase`}
              disabled={!canWrite || busy !== null}
              loading={busy === "erase"}
              onPress={() =>
                void Dialog.confirm({
                  title: gt`Erase this memory?`,
                  message: gt`Its text is removed from this computer's memory and its history. Archive it instead if you might want it back.`,
                  confirmText: gt`Erase`,
                  cancelText: gt`Cancel`,
                  destructive: true,
                  onConfirm: () => void act("erase"),
                })
              }
            />
          </View>
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}
