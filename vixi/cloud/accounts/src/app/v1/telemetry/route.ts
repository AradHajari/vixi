import { ApiError, handler, json } from "@/lib/api";
import { readCapped } from "@/lib/body";
import { clientAddress, rateLimit } from "@/lib/rate-limit";
import { ingest, MAX_PACKAGE_BYTES, parsePackage } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

/** Opt-in usage stats ingest (upstream's shared-metrics contract; src/lib/telemetry.ts). */
export const POST = handler(async (req: Request) => {
  rateLimit(`telemetry:${clientAddress(req)}`, 120, 60 * 60_000);
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_PACKAGE_BYTES) throw new ApiError(413, "too_large", "Packages are capped at 1 MiB.");
  const raw = await readCapped(req, MAX_PACKAGE_BYTES, "Packages are capped at 1 MiB.");
  const pkg = parsePackage(raw, req.headers.get("content-encoding"));
  const outcome = await ingest(pkg);
  return json({ status: "accepted", duplicate: outcome === "duplicate" }, { status: 202 });
});
