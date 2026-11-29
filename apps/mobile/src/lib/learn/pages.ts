// Multi-page photo capture (contract §2.3, §7) and page → question assignment for submissions. Pure, unit tested.

export interface Shot {
  key: string;
  uri: string;
  w: number;
  h: number;
  status: "local" | "uploading" | "sent" | "error";
  /** Capture item id once uploaded. */
  itemId?: string;
  error?: string;
}

let n = 0;
export const shotKey = () => `shot_${Date.now().toString(36)}_${(n++).toString(36)}`;

export function addShot(list: Shot[], s: Omit<Shot, "key" | "status">, max = 30): Shot[] {
  if (list.length >= max) return list;
  return [...list, { ...s, key: shotKey(), status: "local" }];
}

/** Retake keeps the page's place; the old upload (if any) must be deleted by the caller (`replaced`). */
export function retakeShot(list: Shot[], key: string, s: Omit<Shot, "key" | "status">): { list: Shot[]; replaced: Shot | null } {
  const old = list.find((x) => x.key === key) ?? null;
  return { list: list.map((x) => (x.key === key ? { ...s, key: shotKey(), status: "local" as const } : x)), replaced: old };
}

export const removeShot = (list: Shot[], key: string) => list.filter((x) => x.key !== key);
export const patchShot = (list: Shot[], key: string, p: Partial<Shot>) => list.map((x) => (x.key === key ? { ...x, ...p } : x));
export const pendingShots = (list: Shot[]) => list.filter((x) => x.status === "local" || x.status === "error");
export const allSent = (list: Shot[]) => list.length > 0 && list.every((x) => x.status === "sent");

/** Mime type from a file uri (camera output is JPEG; library picks can be PNG/HEIC/WebP). */
export function mimeOf(uri: string): string {
  const ext = /\.([a-z0-9]+)(?:\?|$)/i.exec(uri)?.[1]?.toLowerCase();
  return ext === "png" ? "image/png" : ext === "heic" || ext === "heif" ? "image/heic" : ext === "webp" ? "image/webp" : "image/jpeg";
}

/**
 * A first guess at which questions each page answers: questions spread over the pages in order
 * (1 page → every question on it). The student can change it before submitting.
 */
export function defaultAssignment(pageCount: number, questionIds: string[]): string[][] {
  const out: string[][] = Array.from({ length: pageCount }, () => []);
  if (!pageCount) return out;
  questionIds.forEach((q, i) => out[Math.min(pageCount - 1, Math.floor((i * pageCount) / Math.max(1, questionIds.length)))]!.push(q));
  return out;
}

/** Questions no page answers yet (submitting is still allowed; the screen warns). */
export function unassigned(assign: string[][], questionIds: string[]): string[] {
  const used = new Set(assign.flat());
  return questionIds.filter((q) => !used.has(q));
}

export function toggleQuestion(assign: string[][], page: number, q: string): string[][] {
  return assign.map((qs, i) => (i !== page ? qs : qs.includes(q) ? qs.filter((x) => x !== q) : [...qs, q]));
}
