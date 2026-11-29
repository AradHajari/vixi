// Meeting notes (E3.8): written by the meeting teammate (integrations/meetings), never synced from outside. The text
// sits in the blob store; the ACL is the meeting's attendees who are org members (stored as the document's source ACL),
// and Vixi AI is the source of truth for both, so the live re-check is always current.
import type { SourceAcl } from "../acl";
import type { Connector, ConnectorEnv, SourceItem } from "./types";

const NOBODY: SourceAcl = { publicInOrg: false, users: [], groups: [] };

export function meetingConnector(env: ConnectorEnv): Connector {
  return {
    provider: "meeting",
    async listChanges() { return { items: [], cursor: null, more: false }; },
    async fetch(doc: SourceItem) {
      const key = doc.meta?.blobKey;
      if (typeof key !== "string") throw new Error("meeting notes have no stored text");
      const blob = await env.blobs.getBlob(key);
      if (!blob) throw new Error("stored meeting notes are missing");
      return { text: new TextDecoder().decode(blob.bytes) };
    },
    // Fail closed: notes without a stored audience are visible to nobody.
    async acl(doc: SourceItem) {
      const a = doc.meta?.sourceAcl as SourceAcl | undefined;
      return a && Array.isArray(a.users) && Array.isArray(a.groups) ? { ...a, publicInOrg: false } : NOBODY;
    },
    async recheck() { return true; },
  };
}
