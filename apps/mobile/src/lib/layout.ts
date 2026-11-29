// Wide screens (iPad, Mac "Designed for iPad", landscape): the phone layout is centred in a readable column instead of
// stretched edge to edge. Phones are untouched.
export const WIDE_BREAKPOINT = 700;
export const CONTENT_MAX_WIDTH = 760;
export const SHEET_MAX_WIDTH = 640;

/** The width cap for app content at this window width, or undefined on a phone. */
export function contentMaxWidth(windowWidth: number): number | undefined {
  return windowWidth >= WIDE_BREAKPOINT ? CONTENT_MAX_WIDTH : undefined;
}
