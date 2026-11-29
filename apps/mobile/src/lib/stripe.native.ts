// Stripe React Native (Android/iOS): PaymentSheet in setup mode to save a card, and 3-D Secure for payments.
// Card details are typed only into Stripe's own sheet; nothing card-related passes through our code.
import { handleNextAction, handleNextActionForSetup, initPaymentSheet, PaymentSheet, presentPaymentSheet } from "@stripe/stripe-react-native";
import { STRIPE_RETURN_URL, type CardSetup } from "./stripe.types";

export * from "./stripe.types";

/** Presents PaymentSheet for a SetupIntent. Resolves "added" or "cancelled"; throws with Stripe's message on errors. */
export async function addCardWithPaymentSheet(s: CardSetup, currency: string): Promise<"added" | "cancelled"> {
  if (!s.ephemeralKey) throw new Error("This server can't add cards from the app yet.");
  const init = await initPaymentSheet({
    merchantDisplayName: "Vixi AI",
    customerId: s.customerId,
    customerEphemeralKeySecret: s.ephemeralKey,
    setupIntentClientSecret: s.clientSecret,
    googlePay: { merchantCountryCode: "CA", testEnv: true, currencyCode: currency || "CAD" },
    applePay: { merchantCountryCode: "CA" },
    returnURL: STRIPE_RETURN_URL,
    style: "alwaysDark",
    // Cards only (SetupIntents are card-only): no Link "save my info" (email/phone to Link), no delayed methods.
    link: { display: PaymentSheet.LinkDisplay.NEVER },
    allowsDelayedPaymentMethods: false,
  });
  if (init.error) throw new Error(init.error.localizedMessage || init.error.message);
  const r = await presentPaymentSheet();
  if (r.error) {
    if (r.error.code === "Canceled") return "cancelled";
    throw new Error(r.error.localizedMessage || r.error.message);
  }
  return r.didCancel ? "cancelled" : "added";
}

/** Runs the bank's 3-D Secure challenge for a PaymentIntent in requires_action. */
export async function stripeHandleNextAction(clientSecret: string): Promise<void> {
  const r = await handleNextAction(clientSecret, STRIPE_RETURN_URL);
  if (r.error) throw new Error(r.error.code === "Canceled" ? "Bank confirmation cancelled." : r.error.localizedMessage || r.error.message);
}

/** Runs the bank's check for a SetupIntent in requires_action (a plan's trial on a 3-D Secure card). */
export async function stripeHandleNextActionForSetup(clientSecret: string): Promise<void> {
  const r = await handleNextActionForSetup(clientSecret, STRIPE_RETURN_URL);
  if (r.error) throw new Error(r.error.code === "Canceled" ? "Bank confirmation cancelled." : r.error.localizedMessage || r.error.message);
}

export const stripeSupported = true;
