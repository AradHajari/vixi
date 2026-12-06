import type { Metadata } from "next";
import { DocPage, docMetadata } from "@/components/docs/docs-page";

export function generateMetadata(): Promise<Metadata> {
  return docMetadata("self-host");
}

export default function Page() {
  return <DocPage page="self-host" />;
}
