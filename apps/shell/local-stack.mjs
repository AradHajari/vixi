// The local dev stack (scripts/dev up; ports in infra/dev/ENDPOINTS.md): the one place the web-built clients (apps/shell,
// apps/desktop's UI, apps/mobile-cap) get its URLs. Native clients keep their own copy next to their staging/production hosts
// (desktop src-tauri/src/env.rs, macos TavixEnvironment, mobile app.config.ts) with the same ports and the same override:
//   VIXI_LOCAL_HOST   the host the direct loopback ports are reached on (default localhost; 10.0.2.2 from an Android emulator
//                     without `adb reverse`, a LAN IP for a phone).
// Browser dev servers never call these URLs from the page (the stack's CORS list does not include their origins): they proxy
// same-origin /__api and /__edge to them (localProxy), as apps/shell does for staging.

export const LOCAL_PORTS = Object.freeze({ api: 18080, edge: 18081, web: 18300 });

/** @param {Record<string, string | undefined>} [env] */
export function localStack(env = process.env) {
  const host = (env.VIXI_LOCAL_HOST || "localhost").trim().replace(/^https?:\/\//, "").replace(/[/:].*$/, "");
  const at = (port) => `http://${host}:${port}`;
  return { host, api: at(LOCAL_PORTS.api), edge: at(LOCAL_PORTS.edge), web: at(LOCAL_PORTS.web) };
}

/** Vite `server.proxy` entries: same-origin /__api and /__edge to the local control API and edge (WebSockets included). The
 *  Origin header is the local website's, which the stack allows. */
export function localProxy(env = process.env) {
  const s = localStack(env);
  const strip = (prefix) => (p) => p.replace(new RegExp(`^${prefix}`), "");
  return {
    "/__api": { target: s.api, changeOrigin: true, headers: { origin: s.web }, rewrite: strip("/__api") },
    "/__edge": { target: s.edge, changeOrigin: true, ws: true, headers: { origin: s.web }, rewrite: strip("/__edge") },
  };
}
