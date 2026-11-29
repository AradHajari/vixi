// Keeps the Spotlight index in step with the chat list (only when the user opted in) and opens tapped results.
import { onSpotlightOpen, routeFor, syncSpotlight } from "@hermes/spotlight";
import { useRouter } from "expo-router";
import { useEffect } from "react";
import { spotlightPrefs } from "@/lib/spotlight";
import { useStore } from "@/lib/store";

export function SpotlightHost() {
  const router = useRouter();
  const signedIn = useStore((s) => s.signedIn);
  const sessions = useStore((s) => s.sessions);
  const prefs = spotlightPrefs.use();
  useEffect(() => {
    if (!signedIn) return;
    void syncSpotlight(sessions, prefs);
  }, [signedIn, sessions, prefs]);
  useEffect(() => {
    if (!signedIn) return;
    return onSpotlightOpen((id) => router.push(routeFor(id) as never));
  }, [signedIn, router]);
  return null;
}
