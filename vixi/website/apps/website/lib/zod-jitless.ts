// zod 4 probes for eval support with `Function("")` the first time it parses an object. Under the web app's CSP (no
// 'unsafe-eval', lib/csp.ts) the probe throws and is caught, but Chrome still records a Content-Security-Policy issue
// on every /app load (Lighthouse best-practices 96, QA round 2b). `jitless` skips the probe and the eval fast path.
// zod keeps its settings on this shared global (zod/v4/core: globalThis.__zod_globalConfig), so this may run before or
// after zod loads, but it must run before the first object schema is CONSTRUCTED: z.object() reads `jitless` (and runs
// the probe) at construction, and @hermes/protocol builds its schemas at import time. instrumentation-client.ts
// imports this ahead of all app code; components/app-i18n.tsx keeps an import as a second line.
const g = globalThis as { __zod_globalConfig?: { jitless?: boolean } };
(g.__zod_globalConfig ??= {}).jitless = true;

export {};
