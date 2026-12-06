// Vixi AI for Chrome download (/dl/vixi-ai-chrome.zip; the old /dl/tavix-chrome.zip and /dl/hermes-chrome.zip redirect here, next.config.ts): the built extension (bundled at build time by scripts/copy-extension.mjs) zipped
// under one folder, plus server.json {site} so a fresh install connects to this site with no setup.
import bundle from "@/lib/generated/extension-files.json";
import { runtimeConfig } from "@vixi/ui/lib/env";
import { zip } from "@/lib/zip";

export const dynamic = "force-dynamic";

const FOLDER = "Vixi AI for Chrome";

export function GET(req: Request) {
  const b = bundle as { version: string | null; files: { path: string; b64: string }[] };
  if (!b.files.length) return Response.json({ error: { code: "not_found", message: "Vixi AI for Chrome is not built into this site." } }, { status: 404 });
  const site = runtimeConfig().webUrl ?? new URL(req.url).origin;
  const entries = b.files.map((f) => ({ path: `${FOLDER}/${f.path}`, data: Buffer.from(f.b64, "base64") }));
  entries.push({ path: `${FOLDER}/server.json`, data: Buffer.from(JSON.stringify({ site }) + "\n") });
  return new Response(new Uint8Array(zip(entries)), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="vixi-ai-chrome-${b.version}.zip"`,
      "cache-control": "no-store",
    },
  });
}
