// Keyboard height as a Reanimated shared value that follows the keyboard's own animation (iOS gives its duration), so
// the composer rides up with the keyboard instead of jumping. Reduce Motion: it snaps. iOS only: Android resizes the window itself; web: 0.
import { useEffect } from "react";
import { Dimensions, Keyboard, Platform } from "react-native";
import { Easing, useSharedValue, withTiming } from "react-native-reanimated";
import { REDUCED_MOTION } from "./motion";

/** Height of the keyboard that overlaps the screen, from a keyboardWillChangeFrame event. */
export function overlapOf(e: { endCoordinates: { screenY: number; height: number } }, screenHeight: number): number {
  return Math.max(0, Math.min(e.endCoordinates.height, screenHeight - e.endCoordinates.screenY));
}

const SPACE_3 = 12; // theme space(3), inlined so this module stays free of theme/RN imports
const SPACE_4 = 16;
const CURVE = Easing.bezier(0.25, 0.1, 0.25, 1);

/** Bottom-sheet geometry for a keyboard of height `inset`: root padding, panel padding and the panel's max height. */
export function sheetLayout(inset: number, bottomSafe: number, windowH: number, topSafe: number, maxHeight: `${number}%` | number) {
  "worklet"; // runs inside useAnimatedStyle on the UI thread: only Math/parseFloat and the inlined constants
  const wanted = typeof maxHeight === "number" ? maxHeight : (parseFloat(maxHeight) / 100) * windowH;
  return {
    rootPad: inset,
    // The keyboard already covers the home-indicator area: don't pad for it twice.
    panelPad: Math.max(SPACE_3, bottomSafe + SPACE_3 - inset),
    maxH: Math.max(0, Math.min(wanted, windowH - inset - topSafe - SPACE_4)),
  };
}

/**
 * Backdrop/handle tap: with the keyboard up it only lowers it (the sheet and the edit stay); the next tap closes.
 * isVisible() can be stale (hardware keyboard), so if the keyboard is still "up" after it should have hidden, close.
 */
export function dismissOrClose(kb: { isVisible(): boolean; dismiss(): void; addListener?(ev: "keyboardWillHide", cb: () => void): { remove(): void } }, onClose: () => void, wait: (fn: () => void, ms: number) => void = setTimeout, onDirty?: () => void) {
  // A dirty sheet (unsaved edit) never closes from a backdrop tap: onDirty asks instead.
  const close = onDirty ?? onClose;
  if (!kb.isVisible()) { close(); return; }
  // keyboardDidHide (what isVisible() follows) lands after the whole hide animation; keyboardWillHide proves the dismiss worked at once.
  let hid = false;
  const sub = kb.addListener?.("keyboardWillHide", () => { hid = true; });
  kb.dismiss();
  wait(() => { sub?.remove(); if (!hid && kb.isVisible()) close(); }, 700);
}

export function useKeyboardInset() {
  const inset = useSharedValue(0);
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const screenH = () => Dimensions.get("screen").height;
    const to = (v: number, duration: number) => { inset.value = REDUCED_MOTION ? v : withTiming(v, { duration: duration > 0 ? duration : 250, easing: CURVE }); };
    // A sheet opened while a keyboard is already up starts lifted.
    const m = Keyboard.metrics?.();
    if (m) inset.value = overlapOf({ endCoordinates: m }, screenH());
    const sub = Keyboard.addListener("keyboardWillChangeFrame", (e) => to(overlapOf(e, screenH()), e.duration));
    const hide = Keyboard.addListener("keyboardWillHide", (e) => to(0, e.duration));
    // Opened while a keyboard was already closing: metrics() above still held its old frame and the will-hide event fired before
    // this subscription, so the sheet stayed lifted over empty space (quick-add Enter -> new-event sheet). did-hide settles it.
    const gone = Keyboard.addListener("keyboardDidHide", () => { if (inset.value !== 0) to(0, 180); });
    return () => { sub.remove(); hide.remove(); gone.remove(); };
  }, [inset]);
  return inset;
}
