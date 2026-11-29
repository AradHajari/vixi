// Public links for a file (docs/FILES.md §6): copy one (reusing an active link, else a new 7-day one) or stop them.
import type { FileLink } from "@hermes/protocol";
import * as Clipboard from "expo-clipboard";
import { haptics } from "./haptics";
import { hermes } from "./hermes";
import { LINK_STRINGS as S } from "./files";

const statusOf = (e: unknown) => (e && typeof e === "object" && "status" in e ? Number((e as { status: unknown }).status) : 0);

/** Active links of one file; null when this Vixi has no links API yet (older instance), so the actions stay hidden. */
export async function activeLinks(fileId: string): Promise<FileLink[] | null> {
  try { return await hermes.listFileLinks(fileId); } catch (e) {
    const s = statusOf(e);
    if (s === 404 || s === 405 || s === 501) return null;
    throw e;
  }
}

/** One tap → a working link in the clipboard. Reuses the newest active link rather than piling up new ones. */
export async function copyPublicLink(fileId: string, known?: FileLink[] | null): Promise<FileLink> {
  const active = known ?? (await activeLinks(fileId)) ?? [];
  let link = active[0];
  if (!link) {
    try { link = await hermes.createFileLink(fileId, { expiresInDays: 7 }); } catch (e) {
      throw new Error(statusOf(e) === 409 ? S.tooMany : S.failed);
    }
  }
  await Clipboard.setStringAsync(link.url);
  haptics.success();
  return link;
}

export async function stopPublicLinks(fileId: string, known?: FileLink[] | null): Promise<number> {
  const active = known ?? (await activeLinks(fileId)) ?? [];
  for (const l of active) await hermes.revokeFileLink(l.id);
  if (active.length) haptics.success();
  return active.length;
}
