import type { Metadata } from "next";
import { Activity } from "@vixi/ui/components/app/activity";

export const metadata: Metadata = { title: "Activity today" };

export default function ActivityPage() {
  return <Activity />;
}
