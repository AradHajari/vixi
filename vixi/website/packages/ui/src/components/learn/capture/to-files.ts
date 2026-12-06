"use client";
// Captured photos → File objects for the existing files pipeline (contract §2.3 "Chat attachments"): the laptop
// downloads each blob with the bearer, then the caller hands the Files to the composer draft's add (upload + chips).
import type { CaptureItem } from "@hermes/protocol";
import type { HermesClient } from "@hermes/client";
import { eduApi } from "@hermes/client/edu";
import { photoFileName } from "./logic";

/** Downloads each captured blob (bearer) and wraps it as a File named "Photo 1.jpg", … in capture order. */
export async function captureItemsToFiles(client: HermesClient, items: CaptureItem[]): Promise<File[]> {
  const edu = eduApi(client);
  const sorted = [...items].sort((a, b) => a.ord - b.ord);
  return Promise.all(sorted.map(async (item, i) => {
    const blob = await (await edu.blob(item.blob)).blob();
    const mime = blob.type && blob.type.startsWith("image/") ? blob.type : /\.png$/i.test(item.blob) ? "image/png" : "image/jpeg";
    return new File([blob], photoFileName(i, mime), { type: mime, lastModified: Date.parse(item.createdAt) || Date.now() });
  }));
}
