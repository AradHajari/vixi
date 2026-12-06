import type { Metadata } from "next";
import { CodePage } from "@vixi/ui/components/app/code/workbench";

export const metadata: Metadata = { title: "Projects" };

export default function Page() {
  return <CodePage />;
}
