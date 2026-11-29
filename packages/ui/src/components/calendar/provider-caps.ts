// What the event drawer may offer per calendar provider. The Vixi calendar has no conferencing and sends no mail, so the
// "Add video call" and "Email guests" toggles stay hidden for it until that is built (QA-080).
export function providerCaps(provider: string | undefined) {
  const vixi = provider === "vixi";
  return { addVideo: !vixi, emailGuests: !vixi };
}
