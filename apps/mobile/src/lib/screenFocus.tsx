// Is the screen a component sits on the one in front? Endless animations (the orb's breathing, shimmers, spinners,
// skeletons) stop while their screen is covered: tabs and pushed screens stay mounted, and every looping animation on
// them still ran each frame on the UI thread (iOS QA r2: idle CPU grew from ~5% to 12-18% over a long session as
// screens piled up). Every screen is wrapped in <ScreenFocus> by the navigators' `screenLayout`; outside a screen
// (root-level hosts) there is no focus to follow, so it reads as "in front".
import { useIsFocused } from "expo-router";
import { createContext, useContext, type ReactNode } from "react";

const Focused = createContext(true);

export function ScreenFocus({ children }: { children: ReactNode }) {
  const parent = useContext(Focused);
  const focused = useIsFocused();
  return <Focused.Provider value={parent && focused}>{children}</Focused.Provider>;
}

export function useScreenFocused(): boolean {
  return useContext(Focused);
}
