// The one-time setup code of a new self-hosted server. install.sh prints <webUrl>/#setup=<code>: a fragment, so it never
// reaches a server log. It is taken out of the address bar and history before anything else runs (the router copies the
// hash into ?next=) and lives only in this module's memory: never stored, never logged.

let token: string | null = null;

/** The code in what the person pasted: the whole setup link, or just the code. */
export function parseSetupToken(input: string): string {
  const s = input.trim();
  const m = /[#&]setup=([^&\s]*)/.exec(s);
  if (!m) return s;
  try { return decodeURIComponent(m[1]!); } catch { return m[1]!; }
}

type Loc = Pick<Location, "hash" | "pathname" | "search">;
/** Takes the code out of the address. True when there was one. */
export function captureSetupToken(loc: Loc = location, hist: Pick<History, "replaceState" | "state"> = history): boolean {
  if (!/^#(?:.*&)?setup=/.test(loc.hash)) return false;
  const found = parseSetupToken(loc.hash);
  const rest = loc.hash.slice(1).split("&").filter((p) => !p.startsWith("setup=")).join("&");
  hist.replaceState(hist.state, "", loc.pathname + loc.search + (rest ? `#${rest}` : ""));
  if (found && found.length <= 500) token = found;
  return true;
}

export const setupToken = (): string | null => token;
export function clearSetupToken(): void { token = null; }
