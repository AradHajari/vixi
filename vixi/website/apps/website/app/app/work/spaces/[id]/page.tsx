import type { Metadata } from "next";
import { SpaceDetail } from "@vixi/ui/components/work-app/spaces";

export const metadata: Metadata = { title: "Space" };

export default function Page() {
  return <SpaceDetail />;
}
