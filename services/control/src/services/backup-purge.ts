// Removes a deleted account's volume backups (restic repository at s3://<bucket>/users/<instance id>/) from R2/S3.
// A minimal SigV4 client (list + delete) so control needs no SDK; `fetch` is injectable for tests.
import { createHash, createHmac } from "node:crypto";

export interface BackupS3 { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string; region?: string }

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const hmac = (k: string | Buffer, s: string) => createHmac("sha256", k).update(s).digest();
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function sign(c: BackupS3, method: string, path: string, query: Record<string, string>, now: Date) {
  const url = new URL(c.endpoint);
  const amz = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amz.slice(0, 8);
  const region = c.region ?? "auto";
  const canonQuery = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k]!)}`).join("&");
  const canonPath = path.split("/").map(enc).join("/");
  const payload = sha("");
  const headers = `host:${url.host}\nx-amz-content-sha256:${payload}\nx-amz-date:${amz}\n`;
  const signed = "host;x-amz-content-sha256;x-amz-date";
  const canon = [method, canonPath, canonQuery, headers, signed, payload].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const sts = ["AWS4-HMAC-SHA256", amz, scope, sha(canon)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`, day), region), "s3"), "aws4_request");
  const sig = createHmac("sha256", key).update(sts).digest("hex");
  return {
    url: `${url.origin}${canonPath}${canonQuery ? `?${canonQuery}` : ""}`,
    headers: { "x-amz-date": amz, "x-amz-content-sha256": payload, authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${sig}` },
  };
}

/** Deletes every object under `users/<instanceId>/`. Returns how many went. Throws on any S3 error (the caller retries). */
export async function purgeUserBackups(c: BackupS3, instanceId: string, f: typeof fetch = fetch, now: () => Date = () => new Date()): Promise<number> {
  if (!/^[0-9a-f-]{8,64}$/i.test(instanceId)) throw new Error("bad instance id");
  const prefix = `users/${instanceId}/`;
  let deleted = 0, token = "";
  for (let page = 0; page < 1000; page++) {
    const q: Record<string, string> = { "list-type": "2", prefix };
    if (token) q["continuation-token"] = token;
    const l = sign(c, "GET", `/${c.bucket}`, q, now());
    const res = await f(l.url, { headers: l.headers, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`backup list failed: ${res.status}`);
    const xml = await res.text();
    const keys = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]!.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'"));
    for (const k of keys) {
      if (!k.startsWith(prefix)) throw new Error("backup list returned a key outside the account prefix");   // never delete outside it
      const d = sign(c, "DELETE", `/${c.bucket}/${k}`, {}, now());
      const r = await f(d.url, { method: "DELETE", headers: d.headers, signal: AbortSignal.timeout(30_000) });
      if (!r.ok && r.status !== 404) throw new Error(`backup delete failed: ${r.status}`);
      deleted++;
    }
    const next = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1];
    if (!next || /<IsTruncated>false<\/IsTruncated>/.test(xml)) break;
    token = next.replace(/&amp;/g, "&");
  }
  return deleted;
}
