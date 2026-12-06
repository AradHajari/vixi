import { runtimeConfig } from "@vixi/ui/lib/env";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(runtimeConfig(), { headers: { "cache-control": "no-store" } });
}
