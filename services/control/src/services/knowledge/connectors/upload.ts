// Uploads: files posted to a Space (POST /v1/spaces/:id/files). Push-based, so listChanges has nothing to pull; the
// raw file sits in the blob store and fetch() extracts its text. The ACL is the Space audience, and Vixi AI is the source
// of truth for it, so the live re-check is always current.
import { extractText } from "../extract";
import type { Connector, ConnectorEnv, SourceItem } from "./types";

export function uploadConnector(env: ConnectorEnv): Connector {
  return {
    provider: "upload",
    async listChanges() { return { items: [], cursor: null, more: false }; },
    async fetch(doc: SourceItem) {
      const key = doc.meta?.blobKey;
      if (typeof key !== "string") throw new Error("upload has no stored file");
      const blob = await env.blobs.getBlob(key);
      if (!blob) throw new Error("stored file is missing");
      return { text: await extractText(blob.bytes, doc.mime ?? blob.mime, doc.title) };
    },
    acl: () => env.spaceAudience(),
    async recheck() { return true; },
  };
}
