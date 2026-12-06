// Where a spec keeps its screenshots. E2E_EVIDENCE_ROOT moves every spec's folder under one root (a lane's own
// qa-archive folder), so a run never rewrites another lane's evidence. Without it each spec keeps its own default.
import { join } from "node:path";

export const evidenceDir = (name: string, fallback: string) =>
  (process.env.E2E_EVIDENCE_ROOT ? join(process.env.E2E_EVIDENCE_ROOT, name) : fallback);
