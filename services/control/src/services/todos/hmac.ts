import { createHmac } from "node:crypto";
/** base64 HMAC-SHA256 (Todoist webhook signatures). */
export const hmacB64 = (key: string, body: string) => createHmac("sha256", key).update(body).digest("base64");
