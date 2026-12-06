import type { Metadata } from "next";
import { FilesPage } from "@vixi/ui/components/app/files-page";

export const metadata: Metadata = { title: "Files" };

export default function Page() {
  return <FilesPage />;
}
