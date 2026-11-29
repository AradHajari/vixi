// Admin › Exposure report: which sources a scan starts from, and where to send an admin who has none.
// Pure: no React, unit-tested in work.test.ts.
import type { ExposureFinding, Source, SourceProvider, Space } from "@hermes/client";

/** Providers the exposure scanners read (control services/exposure SCANNERS). Uploads live only in Vixi AI: no outside sharing to check. */
export const SCANNABLE: readonly SourceProvider[] = ["drive", "slack", "notion", "github"];

/**
 * `lists` are the sources of each shared (non-personal) Space, in the same order as those Spaces.
 * `ids`: scannable sources plus the sources of earlier findings. `hasUploads`: a shared Space holds uploaded documents.
 * `addHref`: where "Add Google Drive" goes: the company Space, else the first shared Space, else the Spaces list.
 */
export function exposureTargets(spaces: Space[], lists: Source[][], findings: Array<Pick<ExposureFinding, "sourceId">>): { ids: string[]; hasUploads: boolean; addHref: string } {
  const sources = lists.flat();
  const ids = [...new Set([...findings.map((f) => f.sourceId), ...sources.filter((s) => SCANNABLE.includes(s.provider)).map((s) => s.id)])].filter(Boolean);
  const hasUploads = sources.some((s) => s.provider === "upload" && (s.documents ?? 0) > 0);
  const target = spaces.find((s) => s.kind === "company") ?? spaces.find((s) => s.kind !== "personal");
  return { ids, hasUploads, addHref: target ? `/app/work/spaces/${target.id}?add=drive` : "/app/work/spaces" };
}
