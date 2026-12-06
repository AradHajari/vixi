// Runs before any app code on every page (Next's client instrumentation hook), so zod is jitless before the first
// schema is built anywhere: zod decides on its eval fast path when an object schema is constructed, and @hermes/protocol
// builds its schemas at import time (see lib/zod-jitless.ts).
import "./lib/zod-jitless";
