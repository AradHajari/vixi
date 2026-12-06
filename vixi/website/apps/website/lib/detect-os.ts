export type DetectedOs = "mac" | "windows" | "linux" | "android" | "ios";

/** The visitor's system from the User-Agent, for the one primary button on /downloads. null = no guess (show only the web app). */
export function detectOs(ua: string | null | undefined): DetectedOs | null {
  if (!ua) return null;
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios"; // before Mac: iPadOS and iOS UAs also say "like Mac OS X"
  if (/Android/i.test(ua)) return "android"; // before Linux: Android UAs say "Linux"
  if (/Windows/i.test(ua)) return "windows";
  if (/Macintosh|Mac OS X/i.test(ua)) return "mac";
  if (/Linux|X11/i.test(ua)) return "linux";
  return null;
}
