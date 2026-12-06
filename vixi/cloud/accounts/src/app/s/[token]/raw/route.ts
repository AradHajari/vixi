import { filePreview, resolveShare } from "@/lib/shares";

export const dynamic = "force-dynamic";

/** RFC 6266 filename: an ASCII fallback plus the UTF-8 name. */
function disposition(kind: "inline" | "attachment", name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "file";
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * The shared file's bytes. Images, PDFs and plain text show inline; everything else downloads, and
 * nothing is ever served as HTML or SVG on this origin. `sandbox` keeps even an inline PDF from
 * running script with the app's cookies.
 */
export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await ctx.params;
  const share = await resolveShare(token);
  const headers: Record<string, string> = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
  };
  if (share.status !== "ok" || share.row.kind !== "file") {
    const status = share.status === "expired" || share.status === "revoked" ? 410 : 404;
    return new Response("This link isn't available.", { status, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
  }
  const { row, body } = share;
  const preview = filePreview(row.mime);
  const download = new URL(req.url).searchParams.has("download") || preview === "none";
  const type = preview === "none" ? "application/octet-stream" : preview === "text" || preview === "markdown" ? `${row.mime}; charset=utf-8` : row.mime;
  return new Response(Buffer.from(body), {
    headers: {
      ...headers,
      "Content-Type": type,
      "Content-Length": String(body.byteLength),
      "Content-Disposition": disposition(download ? "attachment" : "inline", row.title),
    },
  });
}
