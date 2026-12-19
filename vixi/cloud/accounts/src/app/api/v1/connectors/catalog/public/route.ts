import { json } from "@/lib/api";
import { catalogWire } from "@/lib/connectors/service";

export const dynamic = "force-dynamic";

/** The apps Vixi offers, for a caller that is not signed in yet. */
export function GET(): Response {
  return json(catalogWire());
}
