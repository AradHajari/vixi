// Web build: no Stripe React Native (StripeRoot.native.tsx is the phone version).
import type { PaymentsConfig } from "@hermes/client";
import type { ReactElement } from "react";

export function StripeRoot({ children }: { config: PaymentsConfig | null; children: ReactElement }) {
  return children;
}
