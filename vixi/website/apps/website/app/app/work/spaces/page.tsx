import type { Metadata } from "next";
import { SpacesPage } from "@vixi/ui/components/work-app/spaces";

export const metadata: Metadata = { title: "Spaces" };

export default function Page() {
  return <SpacesPage />;
}
