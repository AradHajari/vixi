// Wraps the app in StripeProvider only when the backend runs the real (Stripe) processor.
import type { PaymentsConfig } from "@hermes/client";
import { StripeProvider } from "@stripe/stripe-react-native";
import type { ReactElement } from "react";

export const APPLE_MERCHANT_ID = "merchant.com.hermes.cloud";

export function StripeRoot({ config, children }: { config: PaymentsConfig | null; children: ReactElement }) {
  if (config?.processor !== "stripe" || !config.publishableKey) return children;
  return (
    <StripeProvider publishableKey={config.publishableKey} merchantIdentifier={APPLE_MERCHANT_ID} urlScheme="hermes">
      {children}
    </StripeProvider>
  );
}
