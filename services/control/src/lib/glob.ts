// Wildcard matching without regular expressions. Globs built into RegExp (`.*` repeated, optional groups) backtrack
// catastrophically: one 250 KB argument froze the whole control process for ~90 s (TST-sw1-w-001/-003). This matcher is a
// dynamic programme over (token, position): O(tokens x length) time, O(length) memory, whatever the pattern.

type Tok = { t: "lit"; c: string } | { t: "one" } | { t: "seg" } | { t: "any" } | { t: "dirs" };

export interface GlobOptions {
  /** `*` crosses `/` (fnmatch / robots.txt) vs path globs where `*` and `?` stay in one segment and `**` crosses. Default "star". */
  mode?: "star" | "path";
  /** Case-insensitive. */
  ci?: boolean;
}

function tokenize(pattern: string, mode: "star" | "path"): Tok[] {
  const out: Tok[] = [];
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (mode === "star") {
      if (c === "*") { if (out.at(-1)?.t !== "any") out.push({ t: "any" }); } else out.push({ t: "lit", c });
    } else if (c === "*" && pattern[i + 1] === "*") {
      if (pattern[i + 2] === "/") { out.push({ t: "dirs" }); i += 2; } else { if (out.at(-1)?.t !== "any") out.push({ t: "any" }); i += 1; }
    } else if (c === "*") { if (out.at(-1)?.t !== "seg") out.push({ t: "seg" }); }
    else if (c === "?") out.push({ t: "one" });
    else out.push({ t: "lit", c });
  }
  return out;
}

/**
 * True when `s` matches `pattern`. With `prefix`, matching the beginning of `s` is enough (robots.txt rules).
 * Patterns longer than 4 KB never match (they are not legitimate globs and would only burn time).
 */
export function globMatch(pattern: string, s: string, o: GlobOptions & { prefix?: boolean } = {}): boolean {
  if (pattern.length > 4096) return false;
  const ci = !!o.ci;
  const str = ci ? s.toLowerCase() : s;
  const toks = tokenize(ci ? pattern.toLowerCase() : pattern, o.mode ?? "star");
  const n = str.length;
  let cur = new Uint8Array(n + 1);
  cur[0] = 1;
  for (const tok of toks) {
    const next = new Uint8Array(n + 1);
    switch (tok.t) {
      case "lit": for (let p = 0; p < n; p++) if (cur[p] && str[p] === tok.c) next[p + 1] = 1; break;
      case "one": for (let p = 0; p < n; p++) if (cur[p] && str[p] !== "/") next[p + 1] = 1; break;
      case "seg": for (let p = 0; p <= n; p++) { if (cur[p]) next[p] = 1; if (next[p] && p < n && str[p] !== "/") next[p + 1] = 1; } break;
      case "any": for (let p = 0; p <= n; p++) { if (cur[p]) next[p] = 1; if (next[p] && p < n) next[p + 1] = 1; } break;
      case "dirs": {
        // (?:.*/)? : nothing, or anything ending in a slash.
        const closure = new Uint8Array(n + 1);
        for (let p = 0; p <= n; p++) { if (cur[p]) { closure[p] = 1; next[p] = 1; } if (closure[p] && p < n) { closure[p + 1] = 1; if (str[p] === "/") next[p + 1] = 1; } }
        break;
      }
    }
    cur = next;
  }
  if (o.prefix) return cur.some((v) => v === 1);
  return cur[n] === 1;
}
