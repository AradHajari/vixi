import type { Metadata } from "next";
import { NewTeammate } from "@vixi/ui/components/work-app/teammate-new";

export const metadata: Metadata = { title: "New teammate" };

export default function Page() {
  return <NewTeammate />;
}
