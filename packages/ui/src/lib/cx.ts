/** Join class names, skipping falsy values. Server-safe (unlike the one in components/ui.tsx, a client module). */
export function cx(...c: Array<string | false | null | undefined>) {
  return c.filter(Boolean).join(" ");
}
