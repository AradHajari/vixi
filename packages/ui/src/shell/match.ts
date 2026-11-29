/** Tiny path matcher for the shell's route table: `/app/work/spaces/:id`, `/app/learn/*rest`. */
export interface RouteDef<T = unknown> { path: string; element?: T }

export function matchRoute<R extends RouteDef<unknown>>(routes: R[], pathname: string): { route: R; params: Record<string, string> } | null {
  const clean = pathname.replace(/\/+$/, "") || "/";
  const segs = clean.split("/").filter(Boolean);
  for (const route of routes) {
    const pat = route.path.split("/").filter(Boolean);
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < pat.length; i++) {
      const p = pat[i]!;
      if (p.startsWith("*")) { params[p.slice(1)] = segs.slice(i).map(decodeURIComponent).join("/"); break; }
      if (i >= segs.length) { ok = false; break; }
      if (p.startsWith(":")) params[p.slice(1)] = decodeURIComponent(segs[i]!);
      else if (p !== segs[i]) { ok = false; break; }
      if (i === pat.length - 1 && segs.length > pat.length) ok = false;
    }
    if (ok && (pat.length === 0 ? segs.length === 0 : true)) return { route, params };
  }
  return null;
}
