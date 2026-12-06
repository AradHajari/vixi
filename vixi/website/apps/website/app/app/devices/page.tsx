import type { Metadata } from "next";
import { Devices } from "@vixi/ui/components/app/devices";

export const metadata: Metadata = { title: "Devices" };

export default function DevicesPage() {
  return <Devices />;
}
