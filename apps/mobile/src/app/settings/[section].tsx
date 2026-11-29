// Settings sub-pages (pushed over the Settings tab): /settings/account, usage, appearance, approvals, notifications, devices, danger.
import { Redirect, useLocalSearchParams } from "expo-router";
import { AccountSection, CredentialsSection, AppearanceSection, ApprovalsSection, DangerSection, DevicesSection, NotificationsSection, UsageSection } from "@/components/settings/sections";
import { SectionBoundary } from "@/components/settings/shared";

export const SECTIONS = {
  account: { title: "Account", View: AccountSection },
  usage: { title: "Usage", View: UsageSection },
  appearance: { title: "Appearance", View: AppearanceSection },
  credentials: { title: "Saved credentials", View: CredentialsSection },
  approvals: { title: "Approvals", View: ApprovalsSection },
  notifications: { title: "Notifications", View: NotificationsSection },
  devices: { title: "Devices", View: DevicesSection },
  danger: { title: "Danger zone", View: DangerSection },
} as const;

export default function SettingsSectionScreen() {
  const { section } = useLocalSearchParams<{ section?: string }>();
  const s = section && section in SECTIONS ? SECTIONS[section as keyof typeof SECTIONS] : null;
  if (!s) return <Redirect href="/settings" />;
  return <SectionBoundary title={s.title}><s.View /></SectionBoundary>;
}
