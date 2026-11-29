/** Where Stripe sends the user back after a bank (3-D Secure) web page: the app's `hermes` scheme. */
export const STRIPE_RETURN_URL = "hermes://stripe-redirect";

/** POST /v1/payment-methods/setup {surface:"mobile"} */
export interface CardSetup { setupIntentId: string; clientSecret: string; customerId: string; ephemeralKey?: string }
