import type { Metadata } from "next";
import { DocPage, docMetadata } from "@/components/docs/docs-page";

export function generateMetadata(): Promise<Metadata> {
  return docMetadata("getting-started");
}

export default function Page() {
  return <DocPage page="getting-started" />;
}
