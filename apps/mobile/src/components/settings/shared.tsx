// Settings sub-pages (Account, Appearance, Approvals, Notifications, Devices, Danger): one scaffold and one save helper,
// so every page has the same navigation bar, large title, 16 pt gutters, safe-area padding and the same optimistic "patch" behaviour.
import type { Settings } from "@hermes/client";
import { Component, type ComponentRef, type ReactNode, type Ref } from "react";
import { Alert, Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Button, Empty, PageTitle, useScrolled } from "@/components/ui";
import { hermes } from "@/lib/hermes";
import { sanitizeServerCopy } from "@/lib/policy";
import { refreshEngine, refreshMe, setState, useStore } from "@/lib/store";
import { colors, space } from "@/theme";

/** Optimistic settings save; a failure reloads the account and says why. */
export function usePatch() {
  const settings = useStore((s) => s.settings);
  return async (p: Partial<Settings>) => {
    if (settings) setState({ settings: { ...settings, ...p } });
    try { setState({ settings: await hermes.updateSettings(p) }); if ("codingDefaultEngine" in p) void refreshEngine(); }
    catch (e) { void refreshMe(); Alert.alert("Couldn't save", sanitizeServerCopy(e instanceof Error ? e.message : String(e), Platform.OS, (e as { code?: string })?.code)); }
  };
}

export function SettingsPage({ title, lead, children, scrollRef, refresh }: { title: string; /** One quiet line under the large title. */ lead?: string | null; children: ReactNode; scrollRef?: Ref<ComponentRef<typeof ScrollView>>; refresh?: ReactNode }) {
  const insets = useSafeAreaInsets();
  const { scrolled, scrollProps } = useScrolled();
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {/* The bar's small title appears once the large one has scrolled away. */}
      <ScreenHeader largeTitle title={title} scrolled={scrolled} fallback="/settings" />
      <ScrollView ref={scrollRef} {...scrollProps} refreshControl={refresh as never} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: insets.bottom + space(16) }}>
        <PageTitle title={title} lead={lead} />
        {children}
      </ScrollView>
    </View>
  );
}

/** A sub-page that fails to render shows this inside the page (back still works) instead of a blank screen. */
export class SectionBoundary extends Component<{ children: ReactNode; title: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { console.warn("[settings] section render failed", e); }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <SettingsPage title={this.props.title}>
        <View testID="settings-section-failed">
          <Empty icon="alert-circle-outline" title="This page didn't load" body="Go back and open it again."
            action={<Button title="Try again" kind="secondary" size="md" onPress={() => this.setState({ failed: false })} testID="settings-section-retry" />} />
        </View>
      </SettingsPage>
    );
  }
}
