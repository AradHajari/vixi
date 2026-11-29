// Web build of the mobile app: Stripe React Native isn't available there (stripe.native.ts is the phone version).
import type { CardSetup } from "./stripe.types";

export * from "./stripe.types";

export async function addCardWithPaymentSheet(_s: CardSetup, _currency: string): Promise<"added" | "cancelled"> {
  throw new Error("Add cards in the Vixi AI web app or the phone app.");
}
export async function stripeHandleNextAction(_clientSecret: string): Promise<void> {
  throw new Error("Confirm this payment in the Vixi AI web app or the phone app.");
}
export async function stripeHandleNextActionForSetup(_clientSecret: string): Promise<void> {
  throw new Error("Confirm this in the Vixi AI web app or the phone app.");
}
export const stripeSupported = false;
