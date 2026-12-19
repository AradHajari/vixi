import { createFileRoute } from "@tanstack/react-router";
import { BrowserSettingsPanel } from "../components/settings/IntegrationsSettings";

function SettingsBrowserRoute() {
  const { pair } = Route.useSearch();
  return <BrowserSettingsPanel pairCode={pair} />;
}

export const Route = createFileRoute("/_chat/settings/browser")({
  // `?pair=<code>` is the Vixi extension's one-click pairing link.
  validateSearch: (raw: Record<string, unknown>): { pair?: string | undefined } =>
    typeof raw.pair === "string" && raw.pair.length > 0 && raw.pair.length <= 64
      ? { pair: raw.pair }
      : {},
  component: SettingsBrowserRoute,
});
