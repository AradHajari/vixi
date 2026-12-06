import type { Metadata } from "next";
import { SchoolConsole } from "@vixi/ui/components/learn/school/console";

export const metadata: Metadata = { title: "School" };

/** Settings → School: the console for admins of a school organization (only linked from Settings for them). */
export default function SchoolSettingsPage() {
  return <SchoolConsole />;
}
