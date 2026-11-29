/** A short, link-free, single-line version of a message passed in the address bar (anyone can craft such a link). */
export function safeDetail(raw: string): string | null {
  const t = raw.replace(/\s+/g, " ").replace(/https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w-]+\.[\w.-]+/gi, "").replace(/ {2,}/g, " ").trim().slice(0, 160);
  return t || null;
}
