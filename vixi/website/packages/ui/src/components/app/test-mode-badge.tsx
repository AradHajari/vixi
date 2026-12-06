"use client";
// "Test mode" badge for payments and billing: shown whenever the server runs a test processor (Stripe test keys or the
// fake processor), from `PaymentsConfig.testMode` (older servers: paymentsTestMode's fallback).
import { paymentsTestMode, type PaymentsConfig } from "@hermes/protocol";
import { useT } from "../i18n/provider";

export function TestModeBadge({ config }: { config: PaymentsConfig | null | undefined }) {
  const t = useT("app.billing");
  if (!paymentsTestMode(config)) return null;
  return (
    <span className="badge badge-warn" data-testid="test-mode">
      <span className="dot" aria-hidden />{t("testMode")}
    </span>
  );
}
