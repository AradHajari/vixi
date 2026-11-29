// Accessibility state hooks shared by screens and components.
import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

/** True while VoiceOver / TalkBack is running (gestures like press-and-hold need a tap alternative then). */
export function useScreenReader(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isScreenReaderEnabled().then((v) => { if (live) setOn(v); }).catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener("screenReaderChanged", setOn);
    return () => { live = false; sub.remove(); };
  }, []);
  return on;
}
